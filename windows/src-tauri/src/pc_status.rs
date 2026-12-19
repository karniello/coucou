// TrincaPanca (fork do Coucou) — Status do PC: CPU, RAM e disco da máquina local.
// Autor: Ápio Carniello e Silva
// Empresa: Marion
// Projeto original: Coucou, de Louis Raillé (Louis-CFM/coucou) — licença MIT.
// CPU, RAM and disk for the fork's own "Status do PC" pill. Everything is read
// straight from the OS — GetSystemTimes / GlobalMemoryStatusEx /
// GetDiskFreeSpaceExW on Windows, /proc and statvfs on Linux — so no new crate
// is compiled and nothing leaves the machine (CLAUDE.md: no telemetry, network
// calls only to services the user configured). The island owns the card: this
// poller only fills it, so it never sets `event` — a gauge is not news, there
// is no badge and no sound for it.

use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::json;
use tauri::AppHandle;

use crate::integrations::{emit, IntegrationUpdate};

/// One reading, in the units the card formats itself: bytes and a whole
/// percentage, so every language formats the rest its own way.
pub struct Sample {
    pub cpu: u8,
    pub mem_used: u64,
    pub mem_total: u64,
    pub disk_used: u64,
    pub disk_total: u64,
}

/// The two CPU readings are this far apart: long enough for the tick counters
/// to move, short enough that the card never lags behind the machine.
const CPU_WINDOW: Duration = Duration::from_millis(400);

/// Samples the machine. `None` when the OS refuses a figure; the poller then
/// keeps the last card instead of showing zeros.
pub async fn sample() -> Option<Sample> {
    let before = cpu_times()?;
    tokio::time::sleep(CPU_WINDOW).await;
    let after = cpu_times()?;
    // Usage is a rate: the busy share of the ticks that went by, kernel
    // ticks included (they already contain the idle ones).
    let idle = after.0.saturating_sub(before.0);
    let total = after.1.saturating_sub(before.1);
    let cpu = if total == 0 { 0 } else { total.saturating_sub(idle) * 100 / total };
    let (mem_used, mem_total) = memory()?;
    let (disk_used, disk_total) = disk()?;
    Some(Sample { cpu: cpu.min(100) as u8, mem_used, mem_total, disk_used, disk_total })
}

/// The island's refresh, shaped like every other poller in integrations.rs.
pub async fn poll(app: AppHandle) {
    let paused = crate::integrations::PAUSED.load(Ordering::Relaxed);
    if paused || !crate::integrations::enabled(&app, "integration_status") {
        return;
    }
    let Some(sample) = sample().await else { return };
    emit(&app, IntegrationUpdate {
        id: "integration_status",
        data: json!({
            "cpu": sample.cpu,
            "memUsed": sample.mem_used,
            "memTotal": sample.mem_total,
            "diskUsed": sample.disk_used,
            "diskTotal": sample.disk_total,
        }),
        error: None,
        event: None,
    });
}

// ── Windows ───────────────────────────────────────────────────────────────────

/// (idle, total) kernel ticks since boot.
#[cfg(windows)]
fn cpu_times() -> Option<(u64, u64)> {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::GetSystemTimes;

    let ticks = |f: FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
    let (mut idle, mut kernel, mut user) = (FILETIME::default(), FILETIME::default(), FILETIME::default());
    unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).ok()? };
    Some((ticks(idle), ticks(kernel) + ticks(user)))
}

/// (used, total) physical memory.
#[cfg(windows)]
fn memory() -> Option<(u64, u64)> {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let mut status = MEMORYSTATUSEX::default();
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    unsafe { GlobalMemoryStatusEx(&mut status).ok()? };
    let total = status.ullTotalPhys;
    Some((total.saturating_sub(status.ullAvailPhys), total))
}

/// (used, total) on the system drive, whatever letter it wears.
#[cfg(windows)]
fn disk() -> Option<(u64, u64)> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let root = format!("{}\\", std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string()));
    let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
    let mut available = 0u64;
    let mut total = 0u64;
    unsafe {
        GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut available), Some(&mut total), None).ok()?;
    }
    Some((total.saturating_sub(available), total))
}

// ── Linux ─────────────────────────────────────────────────────────────────────

/// (idle, total) jiffies since boot: the first row of /proc/stat, where the
/// fourth and fifth fields are idle and iowait.
#[cfg(target_os = "linux")]
fn cpu_times() -> Option<(u64, u64)> {
    let text = std::fs::read_to_string("/proc/stat").ok()?;
    let row = text.lines().find(|line| line.starts_with("cpu "))?;
    let mut idle = 0u64;
    let mut total = 0u64;
    for (i, field) in row.split_whitespace().skip(1).enumerate() {
        let value: u64 = field.parse().ok()?;
        total = total.checked_add(value)?;
        if i == 3 || i == 4 {
            idle = idle.checked_add(value)?;
        }
    }
    Some((idle, total))
}

/// (used, total) in bytes: MemTotal less what the kernel says is still
/// available, which is the figure the desktop environments show.
#[cfg(target_os = "linux")]
fn memory() -> Option<(u64, u64)> {
    let text = std::fs::read_to_string("/proc/meminfo").ok()?;
    let mut total = None;
    let mut available = None;
    for line in text.lines() {
        let mut parts = line.split(':');
        let key = parts.next()?;
        let value: u64 = parts.next()?.split_whitespace().next()?.parse().ok()?;
        match key {
            "MemTotal" => total = Some(value * 1024),
            "MemAvailable" => available = Some(value * 1024),
            _ => {}
        }
    }
    let total = total?;
    Some((total.saturating_sub(available.unwrap_or(0)), total))
}

/// (used, total) in bytes on the root filesystem.
#[cfg(target_os = "linux")]
fn disk() -> Option<(u64, u64)> {
    let root = std::ffi::CString::new("/").ok()?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(root.as_ptr(), &mut stat) } != 0 {
        return None;
    }
    let block = if stat.f_frsize != 0 { stat.f_frsize } else { stat.f_bsize };
    let total = (stat.f_blocks as u64).saturating_mul(block as u64);
    let free = (stat.f_bavail as u64).saturating_mul(block as u64);
    Some((total.saturating_sub(free), total))
}
