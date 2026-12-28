//! 定时关机 / 重启（电源计划）。
//!
//! 计划保存在 `AppConfig` 的 `powerPlans` 里（`powerDryRun` 控制执行模式），后台线程
//! 每秒检查一次。真正执行系统命令的入口收束在 [`PowerExecutor`] trait：生产使用
//! [`SystemPowerExecutor`]（`shutdown.exe /s|/r /t 0`），测试注入假执行器，绝不触发
//! 真实关机。**默认是演练模式（`powerDryRun = true`）**：到点只记录并广播提示，不
//! 调用系统命令；用户必须在设置页确认后才会切到真实执行。
//!
//! 错过处理：休眠 / 退出 / 应用未运行期间错过的计划不补执行——一次性计划标记过期并
//! 停用，重复计划顺延到下一次。两条口径取更严格者：比计划时间晚超过
//! [`MISSED_GRACE_SECS`] 秒才被看到，或者计划时间早于**本次进程启动时刻**
//! （`started_at`）。后者保证开机自启晚了几十秒登录时，不会一登录就补一次真实关机。

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::{Datelike, Duration as ChronoDuration, Local, NaiveDateTime, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::config::{AppConfig, AppState};

/// 电源事件广播名（与前端 `POWER_EVENT` 一致）。
pub const POWER_EVENT: &str = "power:event";

/// 超过计划时间这么多秒才被调度器看到，就视为「已错过」而不补执行。
pub const MISSED_GRACE_SECS: i64 = 60;

/// 间隔重复的最长周期：30 天。
pub const MAX_INTERVAL_SECS: i64 = 30 * 24 * 3600;

/// 最多保存的计划条数（避免配置无限膨胀）。
const MAX_POWER_PLANS: usize = 100;

/// 关机还是重启。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PowerAction {
    Shutdown,
    Restart,
}

impl PowerAction {
    pub fn label(self) -> &'static str {
        match self {
            Self::Shutdown => "关机",
            Self::Restart => "重启",
        }
    }
}

/// 间隔重复的单位。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IntervalUnit {
    Minutes,
    Hours,
}

/// 触发时间 / 重复规则（与前端 `PowerSchedule` 联合类型一一对应）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PowerSchedule {
    /// 仅一次：本地时间 `YYYY-MM-DDTHH:mm`。
    Once { run_at: String },
    /// 每天本地时间 `HH:mm`。
    Daily { time: String },
    /// 每周指定星期几（1 = 周一 … 7 = 周日）的本地时间 `HH:mm`。
    Weekly { time: String, weekdays: Vec<u8> },
    /// 从添加 / 重新启用时刻起，每隔 `every` 个 `unit` 触发一次。
    Interval { every: u32, unit: IntervalUnit },
}

/// 新建计划时前端提交的字段（其余状态由后端生成）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerPlanInput {
    pub action: PowerAction,
    pub schedule: PowerSchedule,
}

fn default_enabled() -> bool {
    true
}

/// 一条持久化在 `config.json` 里的电源计划。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerPlan {
    pub id: String,
    pub action: PowerAction,
    pub schedule: PowerSchedule,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    pub created_at: i64,
    /// 下一次触发的 Unix 秒级时间戳；由后端计算并持久化，重启后不用重新猜。
    #[serde(default)]
    pub next_run_at: Option<i64>,
    /// 最近一次触发时间（演练也会记录）。
    #[serde(default)]
    pub last_fired_at: Option<i64>,
    /// 最近一次触发是否为演练模式。
    #[serde(default)]
    pub last_dry_run: Option<bool>,
    /// 最近一次触发失败的原因（系统命令失败时保留，界面标红）。
    #[serde(default)]
    pub last_error: Option<String>,
    /// 一次性计划已过期（错过计划时间，未补执行）的时间。
    #[serde(default)]
    pub expired_at: Option<i64>,
}

/// 事件类型：到点触发 / 跳过一次重复计划 / 一次性计划过期。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PowerEventKind {
    Triggered,
    Missed,
    Expired,
}

/// 调度器广播给前端的电源事件（也缓存在 `PowerState.last_event`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerEvent {
    pub kind: PowerEventKind,
    pub plan_id: String,
    pub action: PowerAction,
    pub at: i64,
    pub dry_run: bool,
    pub message: String,
    pub error: Option<String>,
}

/// 前端读取的电源计划快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerSnapshot {
    pub plans: Vec<PowerPlan>,
    pub dry_run: bool,
    pub now: i64,
    pub last_event: Option<PowerEvent>,
}

/// Tauri 托管的运行时状态：只保留最近一次事件供界面兜底展示。
#[derive(Default)]
pub struct PowerState {
    last_event: Mutex<Option<PowerEvent>>,
}

impl PowerState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn last_event(&self) -> Option<PowerEvent> {
        self.last_event
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn set_last_event(&self, event: PowerEvent) {
        *self
            .last_event
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(event);
    }

    /// 恢复默认配置时清掉旧的事件提示（否则界面上还会挂着已删除计划的旧事件）。
    pub fn clear_last_event(&self) {
        *self
            .last_event
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

/// 当前 Unix 秒级时间戳。
pub fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

/// 实际执行关机 / 重启的系统调用抽象：生产用 [`SystemPowerExecutor`]，测试用假实现。
pub trait PowerExecutor: Send + Sync {
    fn execute(&self, action: PowerAction) -> Result<(), String>;
}

/// 生产执行器：调用 Windows 自带的 `shutdown.exe`（不弹控制台窗口）。
pub struct SystemPowerExecutor;

/// 系统自带 `shutdown.exe` 的绝对路径。
///
/// 不写裸名 `shutdown.exe`：Windows 建进程时会先搜应用目录与当前工作目录，那里
/// 若有同名文件会优先执行。优先取 `%SystemRoot%\System32`，环境变量异常时回落默认盘符。
fn shutdown_exe() -> PathBuf {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .filter(|root| root.is_absolute())
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32")
        .join("shutdown.exe")
}

impl PowerExecutor for SystemPowerExecutor {
    fn execute(&self, action: PowerAction) -> Result<(), String> {
        let flag = match action {
            PowerAction::Shutdown => "/s",
            PowerAction::Restart => "/r",
        };
        let mut command = std::process::Command::new(shutdown_exe());
        command.args([flag, "/t", "0"]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let output = command
            .output()
            .map_err(|err| format!("无法调用系统关机命令：{err}"))?;
        if output.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Err(if !stderr.is_empty() {
            format!("系统关机命令失败：{stderr}")
        } else if !stdout.is_empty() {
            format!("系统关机命令失败：{stdout}")
        } else {
            format!("系统关机命令失败：退出码 {}", output.status)
        })
    }
}

// ------------------------------ 时间解析与校验 ------------------------------

fn parse_time(value: &str) -> Result<NaiveTime, String> {
    NaiveTime::parse_from_str(value.trim(), "%H:%M")
        .map_err(|_| "时间格式应为 HH:mm（例如 23:30）".to_string())
}

fn parse_once_naive(value: &str) -> Result<NaiveDateTime, String> {
    NaiveDateTime::parse_from_str(value.trim(), "%Y-%m-%dT%H:%M")
        .map_err(|_| "日期时间格式应为 YYYY-MM-DDTHH:mm（例如 2026-12-31T23:30）".to_string())
}

fn local_timestamp(naive: NaiveDateTime) -> Option<i64> {
    Local
        .from_local_datetime(&naive)
        .earliest()
        .map(|datetime| datetime.timestamp())
}

fn local_from_ts(ts: i64) -> Option<chrono::DateTime<Local>> {
    Local.timestamp_opt(ts, 0).earliest()
}

fn format_local_ts(ts: i64) -> String {
    local_from_ts(ts)
        .map(|datetime| datetime.format("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_else(|| ts.to_string())
}

fn interval_secs(every: u32, unit: IntervalUnit) -> Result<i64, String> {
    let unit_secs: i64 = match unit {
        IntervalUnit::Minutes => 60,
        IntervalUnit::Hours => 3600,
    };
    i64::from(every)
        .checked_mul(unit_secs)
        .ok_or_else(|| "间隔过大".to_string())
}

/// 校验并规范化计划规则（去空白、时间补零、星期去重排序）。
fn normalize_schedule(schedule: PowerSchedule) -> Result<PowerSchedule, String> {
    match schedule {
        PowerSchedule::Once { run_at } => {
            let naive = parse_once_naive(&run_at)?;
            if local_timestamp(naive).is_none() {
                return Err("该本地时间不存在（可能是夏令时切换时段），请换一个时间".to_string());
            }
            Ok(PowerSchedule::Once {
                run_at: naive.format("%Y-%m-%dT%H:%M").to_string(),
            })
        }
        PowerSchedule::Daily { time } => {
            let time = parse_time(&time)?;
            Ok(PowerSchedule::Daily {
                time: time.format("%H:%M").to_string(),
            })
        }
        PowerSchedule::Weekly { time, weekdays } => {
            let time = parse_time(&time)?;
            if weekdays.is_empty() {
                return Err("每周计划至少选择一天".to_string());
            }
            let mut normalized = Vec::new();
            for day in weekdays {
                if !(1..=7).contains(&day) {
                    return Err("星期必须是 1（周一）到 7（周日）".to_string());
                }
                if !normalized.contains(&day) {
                    normalized.push(day);
                }
            }
            normalized.sort_unstable();
            Ok(PowerSchedule::Weekly {
                time: time.format("%H:%M").to_string(),
                weekdays: normalized,
            })
        }
        PowerSchedule::Interval { every, unit } => {
            if every == 0 {
                return Err("间隔必须大于 0".to_string());
            }
            let secs = interval_secs(every, unit)?;
            if secs > MAX_INTERVAL_SECS {
                return Err("间隔不能超过 30 天（最多 43200 分钟或 720 小时）".to_string());
            }
            Ok(PowerSchedule::Interval { every, unit })
        }
    }
}

fn next_daily_after(time: NaiveTime, now: i64) -> Option<i64> {
    let now_dt = local_from_ts(now)?;
    let today = now_dt.date_naive();
    // 多算几天：以防目标时刻正好落在夏令时跳过的空档里。
    for offset in 0..=3 {
        let date = today + ChronoDuration::days(offset);
        if let Some(ts) = local_timestamp(date.and_time(time)) {
            if ts > now {
                return Some(ts);
            }
        }
    }
    None
}

fn next_weekly_after(time: NaiveTime, weekdays: &[u8], now: i64) -> Option<i64> {
    let now_dt = local_from_ts(now)?;
    let today = now_dt.date_naive();
    for offset in 0..=14 {
        let date = today + ChronoDuration::days(offset);
        let weekday = date.weekday().number_from_monday() as u8;
        if !weekdays.contains(&weekday) {
            continue;
        }
        if let Some(ts) = local_timestamp(date.and_time(time)) {
            if ts > now {
                return Some(ts);
            }
        }
    }
    None
}

/// 从 `now` 开始算下一次触发时间（严格大于 `now`）。一次性时间已过返回 `None`。
fn initial_next_run(schedule: &PowerSchedule, now: i64) -> Result<Option<i64>, String> {
    match schedule {
        PowerSchedule::Once { run_at } => {
            let naive = parse_once_naive(run_at)?;
            let ts = local_timestamp(naive).ok_or_else(|| "该本地时间不存在".to_string())?;
            Ok((ts > now).then_some(ts))
        }
        PowerSchedule::Daily { time } => {
            let time = parse_time(time)?;
            Ok(Some(
                next_daily_after(time, now).ok_or_else(|| "无法计算下一次触发时间".to_string())?,
            ))
        }
        PowerSchedule::Weekly { time, weekdays } => {
            let time = parse_time(time)?;
            Ok(Some(
                next_weekly_after(time, weekdays, now)
                    .ok_or_else(|| "无法计算下一次触发时间".to_string())?,
            ))
        }
        PowerSchedule::Interval { every, unit } => {
            let step = interval_secs(*every, *unit)?;
            Ok(Some(now.saturating_add(step)))
        }
    }
}

/// 正常触发后推进下一次：间隔计划保持节拍；日 / 周计划按本地墙钟算下一次。
fn next_after_fire(schedule: &PowerSchedule, due_at: i64, now: i64) -> Option<i64> {
    match schedule {
        PowerSchedule::Once { .. } => None,
        PowerSchedule::Daily { time } => parse_time(time)
            .ok()
            .and_then(|time| next_daily_after(time, now)),
        PowerSchedule::Weekly { time, weekdays } => parse_time(time)
            .ok()
            .and_then(|time| next_weekly_after(time, weekdays, now)),
        PowerSchedule::Interval { every, unit } => interval_secs(*every, *unit).ok().map(|step| {
            let next = due_at.saturating_add(step);
            if next > now {
                next
            } else {
                now.saturating_add(step)
            }
        }),
    }
}

/// 错过计划时间后：重复计划从当前时刻重新开始 / 顺延，不补执行。
fn next_after_missed(schedule: &PowerSchedule, now: i64) -> Option<i64> {
    match schedule {
        PowerSchedule::Once { .. } => None,
        PowerSchedule::Daily { time } => parse_time(time)
            .ok()
            .and_then(|time| next_daily_after(time, now)),
        PowerSchedule::Weekly { time, weekdays } => parse_time(time)
            .ok()
            .and_then(|time| next_weekly_after(time, weekdays, now)),
        PowerSchedule::Interval { every, unit } => interval_secs(*every, *unit)
            .ok()
            .map(|step| now.saturating_add(step)),
    }
}

// ------------------------------ 计划增删改 ------------------------------

fn next_plan_id(existing: &[PowerPlan], now: i64) -> String {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    loop {
        let n = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let id = format!("power-{now}-{n}");
        if !existing.iter().any(|plan| plan.id == id) {
            return id;
        }
    }
}

/// 校验输入并生成一条启用中的新计划。
pub fn create_plan(
    input: PowerPlanInput,
    existing: &[PowerPlan],
    now: i64,
) -> Result<PowerPlan, String> {
    if existing.len() >= MAX_POWER_PLANS {
        return Err(format!(
            "最多保存 {MAX_POWER_PLANS} 条电源计划，请先删除不用的计划"
        ));
    }
    let schedule = normalize_schedule(input.schedule)?;
    let next = initial_next_run(&schedule, now)?;
    if matches!(schedule, PowerSchedule::Once { .. }) && next.is_none() {
        return Err(format!(
            "一次性计划的时间必须晚于当前时间（当前 {}）",
            format_local_ts(now)
        ));
    }
    Ok(PowerPlan {
        id: next_plan_id(existing, now),
        action: input.action,
        schedule,
        enabled: true,
        created_at: now,
        next_run_at: next,
        last_fired_at: None,
        last_dry_run: None,
        last_error: None,
        expired_at: None,
    })
}

/// 启用 / 停用一条计划；返回配置是否真的发生了变化。
///
/// 启用时重新计算下一次触发时间：一次性计划时间已过（或已执行）直接报错；重复计划
/// 从当前时刻起重新计时，避免停用很久后一启用就立刻触发。
pub fn set_enabled(plan: &mut PowerPlan, enabled: bool, now: i64) -> Result<bool, String> {
    if plan.enabled == enabled {
        return Ok(false);
    }
    if !enabled {
        plan.enabled = false;
        // 停用即清掉旧的触发时间：快照里不再挂着「已停用但仍有下次触发时间」的陈旧状态。
        plan.next_run_at = None;
        return Ok(true);
    }

    let schedule = normalize_schedule(plan.schedule.clone())?;
    if matches!(schedule, PowerSchedule::Once { .. }) && plan.last_fired_at.is_some() {
        return Err("该一次性计划已经执行过，请新建一条计划".to_string());
    }
    let next = initial_next_run(&schedule, now)?;
    if matches!(schedule, PowerSchedule::Once { .. }) && next.is_none() {
        return Err("一次性计划的时间已过去，无法重新启用；请新建一条计划".to_string());
    }
    plan.schedule = schedule;
    plan.enabled = true;
    plan.expired_at = None;
    plan.last_error = None;
    plan.next_run_at = next;
    Ok(true)
}

/// 从列表里删除一条计划。
pub fn remove_plan(plans: &mut Vec<PowerPlan>, id: &str) -> Result<bool, String> {
    let Some(index) = plans.iter().position(|plan| plan.id == id) else {
        return Err("找不到要删除的电源计划".to_string());
    };
    plans.remove(index);
    Ok(true)
}

/// `set_config` 收到**整份**配置时，把 `powerPlans` / `powerDryRun` 换回内存里的权威值。
///
/// 与 `ble::preserve_config_keys` 同一个坑：主窗口 / 弹窗各持一份启动时读到的配置
/// 副本，设置页任何开关都会整份回写（`app-store.ts::saveConfig`）；若整份回写能改这
/// 两个键，「切一下主题」就会用过期副本把刚建的关机计划清空、把真实执行悄悄改回演练。
/// 计划只由本文件的五个专用命令写，整份回写不得覆盖。
pub fn preserve_config_keys(incoming: &mut AppConfig, authoritative: &AppConfig) {
    incoming.power_plans = authoritative.power_plans.clone();
    incoming.power_dry_run = authoritative.power_dry_run;
}

// ------------------------------ 调度核心（可单测） ------------------------------

/// 一次调度的结果：配置是否有改动 + 产生的事件。
#[derive(Debug)]
pub struct TickOutcome {
    pub changed: bool,
    pub events: Vec<PowerEvent>,
}

fn make_event(
    plan: &PowerPlan,
    kind: PowerEventKind,
    now: i64,
    dry_run: bool,
    message: String,
    error: Option<String>,
) -> PowerEvent {
    PowerEvent {
        kind,
        plan_id: plan.id.clone(),
        action: plan.action,
        at: now,
        dry_run,
        message,
        error,
    }
}

/// 所有计划调度的纯逻辑入口：检查到期、执行（或演练）、推进下次时间。
///
/// 不读写配置、不碰 Tauri，只修改传入的计划切片并调用注入的执行器，方便单测。
/// 等价于 `tick_plans_since(..., started_at = i64::MIN)`：不按进程启动时刻做额外过滤。
/// 生产调度走 [`tick_plans_since`]（会带上本次进程启动时刻），这里只给单测用。
#[cfg(test)]
pub fn tick_plans(
    plans: &mut [PowerPlan],
    now: i64,
    dry_run: bool,
    executor: &dyn PowerExecutor,
) -> TickOutcome {
    tick_plans_since(plans, now, dry_run, executor, i64::MIN)
}

/// 带「进程启动时刻」的调度：`started_at` 之前就到点的计划一律按错过处理。
///
/// 后台线程传 `started_at = 本次进程启动时刻`：免得开机自启晚了几十秒登录时，把上个
/// 会话错过的计划在 60 秒宽限期内补执行成一次真实关机。传 `i64::MIN` 时与旧口径完全
/// 一致（只有比计划时间晚超过 [`MISSED_GRACE_SECS`] 才算错过）。
pub fn tick_plans_since(
    plans: &mut [PowerPlan],
    now: i64,
    dry_run: bool,
    executor: &dyn PowerExecutor,
    started_at: i64,
) -> TickOutcome {
    // 错过判定：`due_at < max(now - 宽限, 进程启动时刻)` 即算错过。两个条件取并集，
    // 边界口径与原先的 `now - due_at > MISSED_GRACE_SECS` 完全一致。
    let cutoff = (now - MISSED_GRACE_SECS).max(started_at);
    let mut changed = false;
    let mut events = Vec::new();

    for plan in plans.iter_mut() {
        if !plan.enabled {
            continue;
        }

        // 配置可能被手改坏：先规范化；坏了就停用并留下原因，不让坏计划拖垮线程。
        let schedule = match normalize_schedule(plan.schedule.clone()) {
            Ok(schedule) => schedule,
            Err(err) => {
                plan.enabled = false;
                plan.next_run_at = None;
                plan.expired_at = Some(now);
                plan.last_error = Some(format!("计划配置无效：{err}"));
                changed = true;
                events.push(make_event(
                    plan,
                    PowerEventKind::Expired,
                    now,
                    dry_run,
                    format!("{}计划配置无效，已停用：{err}", plan.action.label()),
                    Some(err),
                ));
                continue;
            }
        };
        if schedule != plan.schedule {
            plan.schedule = schedule.clone();
            changed = true;
        }

        let Some(due_at) = plan.next_run_at else {
            // 老配置 / 手改配置缺少 nextRunAt：补算；一次性时间已过则判过期。
            match initial_next_run(&schedule, now) {
                Ok(Some(next)) => {
                    plan.next_run_at = Some(next);
                    changed = true;
                    continue;
                }
                Ok(None) => {
                    plan.enabled = false;
                    plan.expired_at = Some(now);
                    changed = true;
                    events.push(make_event(
                        plan,
                        PowerEventKind::Expired,
                        now,
                        dry_run,
                        format!(
                            "{}计划已过期：缺少触发时间且已超过计划时间",
                            plan.action.label()
                        ),
                        None,
                    ));
                    continue;
                }
                Err(err) => {
                    plan.enabled = false;
                    plan.next_run_at = None;
                    plan.expired_at = Some(now);
                    plan.last_error = Some(err.clone());
                    changed = true;
                    events.push(make_event(
                        plan,
                        PowerEventKind::Expired,
                        now,
                        dry_run,
                        format!("{}计划无法计算触发时间，已停用：{err}", plan.action.label()),
                        Some(err),
                    ));
                    continue;
                }
            }
        };

        if due_at > now {
            continue;
        }

        // 错过太久（休眠 / 退出期间到点 / 早于本次进程启动）：不补执行，防止一开机就关机。
        if due_at < cutoff {
            if matches!(schedule, PowerSchedule::Once { .. }) {
                plan.enabled = false;
                plan.next_run_at = None;
                plan.expired_at = Some(now);
                changed = true;
                events.push(make_event(
                    plan,
                    PowerEventKind::Expired,
                    now,
                    dry_run,
                    format!(
                        "{}计划已过期：错过计划时间（{}），不会补执行",
                        plan.action.label(),
                        format_local_ts(due_at)
                    ),
                    None,
                ));
            } else {
                plan.next_run_at = next_after_missed(&schedule, now);
                changed = true;
                events.push(make_event(
                    plan,
                    PowerEventKind::Missed,
                    now,
                    dry_run,
                    format!(
                        "已跳过一次{}计划（错过计划时间 {}），下次触发时间已顺延",
                        plan.action.label(),
                        format_local_ts(due_at)
                    ),
                    None,
                ));
            }
            continue;
        }

        // 到点：演练模式不碰系统命令；真实模式交给注入的执行器。
        let (execution, used_dry_run) = if dry_run {
            (Ok(()), true)
        } else {
            (executor.execute(plan.action), false)
        };
        let error = execution.err();
        plan.last_fired_at = Some(now);
        plan.last_dry_run = Some(used_dry_run);
        plan.last_error = error.clone();
        plan.expired_at = None;
        if matches!(schedule, PowerSchedule::Once { .. }) {
            plan.enabled = false;
            plan.next_run_at = None;
        } else {
            plan.next_run_at = next_after_fire(&schedule, due_at, now);
        }
        changed = true;

        let message = if let Some(err) = &error {
            format!("{}计划执行失败：{err}", plan.action.label())
        } else if used_dry_run {
            format!("【演练】{}计划已到点（未真正执行）", plan.action.label())
        } else {
            format!("已执行{}计划", plan.action.label())
        };
        events.push(make_event(
            plan,
            PowerEventKind::Triggered,
            now,
            used_dry_run,
            message,
            error,
        ));
    }

    TickOutcome { changed, events }
}

/// 构建前端快照。
pub fn snapshot(app: &AppHandle, config: &AppConfig) -> PowerSnapshot {
    PowerSnapshot {
        plans: config.power_plans.clone(),
        dry_run: config.power_dry_run,
        now: now_secs(),
        last_event: app.state::<PowerState>().last_event(),
    }
}

/// 快路径：当前有没有启用的计划可能已经到点（或缺少 `nextRunAt` 需要补齐）。
///
/// 平时绝大多数轮询都不需要抢配置写锁（原先每秒都取写锁，会和设置保存 / 命令互抢）。
fn needs_tick(plans: &[PowerPlan], now: i64) -> bool {
    plans.iter().any(|plan| {
        plan.enabled
            && match plan.next_run_at {
                Some(due_at) => due_at <= now,
                None => true,
            }
    })
}

/// 把调度改动合并回权威配置：只覆盖快照之后没被其它命令动过的计划。
///
/// 调度在锁外跑（可能正在等 `shutdown.exe`），期间用户可能新增 / 删除 / 停用计划：
/// 删掉或改过的计划以用户命令为准，新加的计划原样保留，避免用旧快照盖掉用户改动。
fn merge_tick(plans: &mut [PowerPlan], snapshot: &[PowerPlan], updated: &[PowerPlan]) {
    for next in updated {
        let Some(before) = snapshot.iter().find(|plan| plan.id == next.id) else {
            continue;
        };
        if before == next {
            continue;
        }
        if let Some(current) = plans.iter_mut().find(|plan| plan.id == next.id) {
            if current == before {
                *current = next.clone();
            }
        }
    }
}

/// 后台线程每秒调用：检查到期计划、执行、落盘、广播事件。
///
/// 锁的分工：先只读快照做快路径判断，没到点直接返回；到点了则调度（含真实
/// `shutdown.exe`）在锁外跑，最后再拿写锁合并回没被命令改过的计划并在锁内落盘
/// （`config::save` 自带写盘串行锁）。这样既不拿着写锁等系统命令，也不会用旧快照
/// 盖掉调度期间用户刚做的改动。
fn tick_and_apply(app: &AppHandle, started_at: i64) {
    let now = now_secs();
    let state = app.state::<AppState>();

    let (snapshot, dry_run) = {
        let guard = state
            .config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !needs_tick(&guard.power_plans, now) {
            return;
        }
        (guard.power_plans.clone(), guard.power_dry_run)
    };

    let mut updated = snapshot.clone();
    let outcome = tick_plans_since(&mut updated, now, dry_run, &SystemPowerExecutor, started_at);

    if outcome.changed {
        let mut guard = state
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        merge_tick(&mut guard.power_plans, &snapshot, &updated);
        if let Err(err) = crate::config::save(app, &guard) {
            log::error!("保存电源计划状态失败：{err}");
        }
    }

    if outcome.events.is_empty() {
        return;
    }
    if let Some(last) = outcome.events.last().cloned() {
        app.state::<PowerState>().set_last_event(last);
    }
    for event in &outcome.events {
        log::info!("电源计划事件：{}", event.message);
        if let Err(err) = app.emit(POWER_EVENT, event) {
            log::warn!("广播电源计划事件失败：{err}");
        }
    }
}

/// 首次检查前的延迟：让主窗口（若本次会创建）先把 `power:event` 监听挂上，
/// 避免启动阶段的错过 / 过期事件广播时还没有任何监听者。
const INITIAL_TICK_DELAY: Duration = Duration::from_secs(2);

/// 启动调度线程（首次检查延迟 [`INITIAL_TICK_DELAY`]，之后每 1s 一次；进程退出时由系统回收）。
///
/// 不在 `setup` 里同步跑首跳：那是主线程，且发生在主窗口创建之前。首跳放到线程里
/// 延迟执行，同时带上本次进程启动时刻（早于它就到点的计划一律按错过处理）。
pub fn init(app: &AppHandle) {
    let started_at = now_secs();
    let handle = app.clone();
    let spawn = std::thread::Builder::new()
        .name("power-scheduler".to_string())
        .spawn(move || {
            std::thread::sleep(INITIAL_TICK_DELAY);
            loop {
                tick_and_apply(&handle, started_at);
                std::thread::sleep(Duration::from_secs(1));
            }
        });
    match spawn {
        Ok(_) => log::info!("电源计划调度线程已启动（每秒检查一次）"),
        Err(err) => log::error!("启动电源计划调度线程失败：{err}"),
    }
}

// ------------------------------ 单元测试 ------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct FakeExecutor {
        calls: Mutex<Vec<PowerAction>>,
        fail_with: Option<String>,
    }

    impl FakeExecutor {
        fn failing(message: &str) -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                fail_with: Some(message.to_string()),
            }
        }

        fn calls(&self) -> Vec<PowerAction> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl PowerExecutor for FakeExecutor {
        fn execute(&self, action: PowerAction) -> Result<(), String> {
            self.calls.lock().unwrap().push(action);
            match &self.fail_with {
                Some(message) => Err(message.clone()),
                None => Ok(()),
            }
        }
    }

    fn local_ts(year: i32, month: u32, day: u32, hour: u32, minute: u32, second: u32) -> i64 {
        Local
            .with_ymd_and_hms(year, month, day, hour, minute, second)
            .single()
            .expect("测试用本地时间必须存在")
            .timestamp()
    }

    fn input(action: PowerAction, schedule: PowerSchedule) -> PowerPlanInput {
        PowerPlanInput { action, schedule }
    }

    fn once_plan(run_at: &str, now: i64) -> PowerPlan {
        create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Once {
                    run_at: run_at.to_string(),
                },
            ),
            &[],
            now,
        )
        .expect("一次性计划应创建成功")
    }

    #[test]
    fn once_plan_requires_future_valid_local_datetime() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let plan = once_plan("2026-06-15T10:30", now);
        assert!(plan.enabled);
        assert_eq!(plan.next_run_at, Some(local_ts(2026, 6, 15, 10, 30, 0)));

        let past = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Once {
                    run_at: "2026-06-15T09:59".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap_err();
        assert!(past.contains("必须晚于当前时间"), "错误信息应清晰：{past}");

        let equal = create_plan(
            input(
                PowerAction::Restart,
                PowerSchedule::Once {
                    run_at: "2026-06-15T10:00".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap_err();
        assert!(equal.contains("必须晚于当前时间"));

        let bad = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Once {
                    run_at: "明天晚上".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap_err();
        assert!(bad.contains("YYYY-MM-DDTHH:mm"), "应提示正确格式：{bad}");
    }

    #[test]
    fn daily_schedule_rolls_to_tomorrow_when_today_time_passed() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let later_today = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Daily {
                    time: "23:30".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap();
        assert_eq!(
            later_today.next_run_at,
            Some(local_ts(2026, 6, 15, 23, 30, 0))
        );

        let already_passed = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Daily {
                    time: "09:00".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap();
        assert_eq!(
            already_passed.next_run_at,
            Some(local_ts(2026, 6, 16, 9, 0, 0))
        );

        let invalid = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Daily {
                    time: "25:00".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap_err();
        assert!(invalid.contains("HH:mm"), "应提示时间格式：{invalid}");
    }

    #[test]
    fn weekly_schedule_respects_selected_weekdays_and_past_time() {
        let now_dt = Local
            .with_ymd_and_hms(2026, 6, 15, 10, 0, 0)
            .single()
            .unwrap();
        let today = now_dt.weekday().number_from_monday() as u8;
        let tomorrow = if today == 7 { 1 } else { today + 1 };
        let now = now_dt.timestamp();

        let later_today = create_plan(
            input(
                PowerAction::Restart,
                PowerSchedule::Weekly {
                    time: "11:15".into(),
                    weekdays: vec![today],
                },
            ),
            &[],
            now,
        )
        .unwrap();
        assert_eq!(
            later_today.next_run_at,
            Some(local_ts(2026, 6, 15, 11, 15, 0))
        );

        let next_week = create_plan(
            input(
                PowerAction::Restart,
                PowerSchedule::Weekly {
                    time: "09:00".into(),
                    weekdays: vec![today],
                },
            ),
            &[],
            now,
        )
        .unwrap();
        assert_eq!(next_week.next_run_at, Some(local_ts(2026, 6, 22, 9, 0, 0)));

        let tomorrow_plan = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Weekly {
                    time: "08:00".into(),
                    weekdays: vec![tomorrow],
                },
            ),
            &[],
            now,
        )
        .unwrap();
        assert_eq!(
            tomorrow_plan.next_run_at,
            Some(local_ts(2026, 6, 16, 8, 0, 0))
        );

        let empty = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Weekly {
                    time: "08:00".into(),
                    weekdays: vec![],
                },
            ),
            &[],
            now,
        )
        .unwrap_err();
        assert!(empty.contains("至少选择一天"));

        let invalid_day = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Weekly {
                    time: "08:00".into(),
                    weekdays: vec![0],
                },
            ),
            &[],
            now,
        )
        .unwrap_err();
        assert!(invalid_day.contains("1（周一）到 7（周日）"));
    }

    #[test]
    fn schedule_normalization_dedupes_weekdays_and_formats_time() {
        let normalized = normalize_schedule(PowerSchedule::Weekly {
            time: " 7:05 ".into(),
            weekdays: vec![5, 1, 5],
        })
        .unwrap();
        assert_eq!(
            normalized,
            PowerSchedule::Weekly {
                time: "07:05".into(),
                weekdays: vec![1, 5],
            }
        );
    }

    #[test]
    fn interval_schedule_validates_range_and_starts_after_one_period() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let plan = create_plan(
            input(
                PowerAction::Restart,
                PowerSchedule::Interval {
                    every: 90,
                    unit: IntervalUnit::Minutes,
                },
            ),
            &[],
            now,
        )
        .unwrap();
        assert_eq!(plan.next_run_at, Some(now + 90 * 60));

        let hours = create_plan(
            input(
                PowerAction::Restart,
                PowerSchedule::Interval {
                    every: 2,
                    unit: IntervalUnit::Hours,
                },
            ),
            &[],
            now,
        )
        .unwrap();
        assert_eq!(hours.next_run_at, Some(now + 2 * 3600));

        let zero = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Interval {
                    every: 0,
                    unit: IntervalUnit::Minutes,
                },
            ),
            &[],
            now,
        )
        .unwrap_err();
        assert!(zero.contains("大于 0"));

        let too_long = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Interval {
                    every: 721,
                    unit: IntervalUnit::Hours,
                },
            ),
            &[],
            now,
        )
        .unwrap_err();
        assert!(too_long.contains("30 天"));

        let max_ok = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Interval {
                    every: 720,
                    unit: IntervalUnit::Hours,
                },
            ),
            &[],
            now,
        )
        .unwrap();
        assert_eq!(max_ok.next_run_at, Some(now + MAX_INTERVAL_SECS));
    }

    #[test]
    fn dry_run_tick_records_trigger_without_calling_executor() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let mut plan = once_plan("2026-06-15T10:30", now);
        let due = plan.next_run_at.unwrap();
        let fake = FakeExecutor::default();
        let mut plans = vec![plan.clone()];

        let outcome = tick_plans(&mut plans, due, true, &fake);
        plan = plans.remove(0);

        assert!(outcome.changed);
        assert!(fake.calls().is_empty(), "演练模式绝不能调用系统执行器");
        assert!(!plan.enabled, "一次性计划触发后应停用");
        assert_eq!(plan.next_run_at, None);
        assert_eq!(plan.last_fired_at, Some(due));
        assert_eq!(plan.last_dry_run, Some(true));
        assert_eq!(plan.last_error, None);
        assert_eq!(outcome.events.len(), 1);
        let event = &outcome.events[0];
        assert_eq!(event.kind, PowerEventKind::Triggered);
        assert!(event.dry_run);
        assert!(event.message.contains("演练"), "{}", event.message);
    }

    #[test]
    fn real_tick_executes_once_and_advances_repeating_plans() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let fake = FakeExecutor::default();

        // 一次性：执行一次后停用。
        let once = once_plan("2026-06-15T10:30", now);
        let due = once.next_run_at.unwrap();
        let mut plans = vec![once];
        let outcome = tick_plans(&mut plans, due, false, &fake);
        assert_eq!(fake.calls(), vec![PowerAction::Shutdown]);
        assert!(!plans[0].enabled);
        assert_eq!(plans[0].last_dry_run, Some(false));
        assert_eq!(outcome.events[0].kind, PowerEventKind::Triggered);
        assert!(!outcome.events[0].dry_run);

        // 间隔：触发后保持节拍推进到下一个周期。
        let fake = FakeExecutor::default();
        let interval = create_plan(
            input(
                PowerAction::Restart,
                PowerSchedule::Interval {
                    every: 1,
                    unit: IntervalUnit::Hours,
                },
            ),
            &[],
            now,
        )
        .unwrap();
        let due = interval.next_run_at.unwrap();
        let mut plans = vec![interval];
        let outcome = tick_plans(&mut plans, due, false, &fake);
        assert_eq!(fake.calls(), vec![PowerAction::Restart]);
        assert!(plans[0].enabled);
        assert_eq!(plans[0].next_run_at, Some(due + 3600));
        assert_eq!(outcome.events.len(), 1);

        // 每日：推进到明天的同一时刻。
        let daily = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Daily {
                    time: "23:30".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap();
        let due = daily.next_run_at.unwrap();
        let mut plans = vec![daily];
        tick_plans(&mut plans, due, true, &fake);
        assert_eq!(plans[0].next_run_at, Some(local_ts(2026, 6, 16, 23, 30, 0)));
        assert_eq!(plans[0].last_fired_at, Some(due));
    }

    #[test]
    fn executor_failure_is_recorded_and_does_not_retry_in_a_loop() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let fake = FakeExecutor::failing("拒绝访问");
        let daily = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Daily {
                    time: "23:30".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap();
        let due = daily.next_run_at.unwrap();
        let mut plans = vec![daily];
        let outcome = tick_plans(&mut plans, due, false, &fake);
        assert_eq!(fake.calls().len(), 1);
        assert_eq!(plans[0].last_error.as_deref(), Some("拒绝访问"));
        assert_eq!(plans[0].last_dry_run, Some(false));
        assert_eq!(
            plans[0].next_run_at,
            Some(local_ts(2026, 6, 16, 23, 30, 0)),
            "失败后也要推进下一次，避免每秒重试"
        );
        let event = &outcome.events[0];
        assert_eq!(event.error.as_deref(), Some("拒绝访问"));
        assert!(event.message.contains("执行失败"));
    }

    #[test]
    fn disabled_plan_never_fires() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let mut plan = once_plan("2026-06-15T10:30", now);
        let due = plan.next_run_at.unwrap();
        assert!(set_enabled(&mut plan, false, now).unwrap());
        assert_eq!(plan.next_run_at, None, "停用后不再挂下次触发时间");
        let fake = FakeExecutor::default();
        let mut plans = vec![plan];
        let outcome = tick_plans(&mut plans, due, false, &fake);
        assert!(!outcome.changed);
        assert!(outcome.events.is_empty());
        assert!(fake.calls().is_empty());
        assert!(!plans[0].enabled);
    }

    #[test]
    fn set_config_payload_cannot_clear_power_plans_or_dry_run() {
        // 反向守卫：`set_config` 整份回写（切主题 / 剪贴板开关等）必须保留电源键，
        // 否则旧配置副本会把刚建的关机计划清空、把真实执行改回演练；其它字段照 payload 生效。
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let plan = once_plan("2026-06-15T10:30", now);
        let authoritative = AppConfig {
            power_plans: vec![plan.clone()],
            power_dry_run: false,
            ..AppConfig::default()
        };
        // 主窗口 store 里的旧副本：计划为空、演练模式还是默认的 true。
        let mut incoming = AppConfig {
            theme: crate::config::Theme::Dark,
            clipboard_retention_days: 7,
            ..AppConfig::default()
        };

        preserve_config_keys(&mut incoming, &authoritative);

        assert_eq!(incoming.power_plans, vec![plan]);
        assert!(!incoming.power_dry_run, "真实执行不能被旧副本悄悄改回演练");
        assert_eq!(incoming.theme, crate::config::Theme::Dark);
        assert_eq!(incoming.clipboard_retention_days, 7);
    }

    #[test]
    fn plans_due_before_process_start_are_missed_not_executed() {
        // 进程启动前就到点的计划，哪怕还在 60 秒宽限期内，也不能补执行。
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let fake = FakeExecutor::default();
        let once = once_plan("2026-06-15T10:30", now);
        let due = once.next_run_at.unwrap();
        let started_at = due + 30; // 登录比计划时间晚了 30 秒（< 60 秒宽限）
        let mut plans = vec![once];

        let outcome = tick_plans_since(&mut plans, started_at, false, &fake, started_at);

        assert!(fake.calls().is_empty(), "启动前到点的计划不能一登录就关机");
        assert!(!plans[0].enabled);
        assert_eq!(outcome.events[0].kind, PowerEventKind::Expired);

        // 进程启动之后才到点的计划照常触发。
        let daily = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Daily {
                    time: "11:00".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap();
        let due = daily.next_run_at.unwrap();
        let mut plans = vec![daily];
        let outcome = tick_plans_since(&mut plans, due, true, &fake, now);
        assert_eq!(outcome.events[0].kind, PowerEventKind::Triggered);
    }

    #[test]
    fn needs_tick_only_when_an_enabled_plan_is_due_or_missing_next_run() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        assert!(!needs_tick(&[], now));

        let future = once_plan("2026-06-15T10:30", now);
        assert!(!needs_tick(std::slice::from_ref(&future), now));

        let mut disabled_due = future.clone();
        disabled_due.enabled = false;
        disabled_due.next_run_at = Some(now - 10);
        assert!(!needs_tick(&[disabled_due], now));

        let due = once_plan("2026-06-15T10:30", now);
        assert!(needs_tick(&[due], local_ts(2026, 6, 15, 10, 30, 0)));

        let mut missing = future.clone();
        missing.next_run_at = None;
        assert!(needs_tick(&[missing], now));
    }

    #[test]
    fn merge_tick_keeps_user_changes_made_while_scheduler_ran() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let a = once_plan("2026-06-15T10:30", now);
        let b = once_plan("2026-06-15T10:31", now);
        let snapshot = vec![a.clone(), b.clone()];

        // 模拟调度：a 到点执行后被停用。
        let mut updated = snapshot.clone();
        updated[0].enabled = false;

        // 调度期间：用户删掉了 b，又新加了一条 c。
        let c = create_plan(
            input(
                PowerAction::Restart,
                PowerSchedule::Daily {
                    time: "22:00".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap();
        let mut live = vec![a.clone(), c.clone()];
        merge_tick(&mut live, &snapshot, &updated);

        assert!(!live[0].enabled, "没被用户改过的计划要接受调度结果");
        assert_eq!(live.len(), 2, "用户删掉的计划不能复活");
        assert_eq!(live[1].id, c.id, "用户新加的计划原样保留");

        // 调度期间用户自己改了 a（比如手动停用）：以用户命令为准，不合并调度结果。
        let updated = vec![PowerPlan {
            next_run_at: None,
            ..snapshot[0].clone()
        }];
        let mut user_changed = snapshot[0].clone();
        user_changed.enabled = false;
        user_changed.next_run_at = None;
        let mut live = vec![user_changed.clone()];
        merge_tick(&mut live, &snapshot, &updated);
        assert_eq!(live[0], user_changed, "调度不能覆盖调度期间用户的改动");
    }

    #[test]
    fn missed_once_expires_while_missed_repeating_reschedules_without_firing() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let fake = FakeExecutor::default();

        // 一次性：错过宽限期 → 过期，不调用执行器。
        let once = once_plan("2026-06-15T10:30", now);
        let due = once.next_run_at.unwrap();
        let mut plans = vec![once];
        let later = due + MISSED_GRACE_SECS + 1;
        let outcome = tick_plans(&mut plans, later, false, &fake);
        assert!(fake.calls().is_empty(), "错过的一次性计划绝不能补执行");
        assert!(!plans[0].enabled);
        assert_eq!(plans[0].expired_at, Some(later));
        assert_eq!(plans[0].next_run_at, None);
        assert_eq!(outcome.events[0].kind, PowerEventKind::Expired);
        assert!(outcome.events[0].message.contains("不会补执行"));

        // 间隔：错过宽限期 → 顺延到 now + 周期，不补执行。
        let interval = create_plan(
            input(
                PowerAction::Restart,
                PowerSchedule::Interval {
                    every: 30,
                    unit: IntervalUnit::Minutes,
                },
            ),
            &[],
            now,
        )
        .unwrap();
        let due = interval.next_run_at.unwrap();
        let mut plans = vec![interval];
        let later = due + MISSED_GRACE_SECS + 5;
        let outcome = tick_plans(&mut plans, later, false, &fake);
        assert!(fake.calls().is_empty());
        assert!(plans[0].enabled);
        assert_eq!(plans[0].next_run_at, Some(later + 30 * 60));
        assert_eq!(outcome.events[0].kind, PowerEventKind::Missed);
        assert_eq!(plans[0].expired_at, None);

        // 宽限期边界：正好 60 秒仍算正常触发。
        let boundary = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Daily {
                    time: "10:30".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap();
        let due = boundary.next_run_at.unwrap();
        let mut plans = vec![boundary];
        tick_plans(&mut plans, due + MISSED_GRACE_SECS, false, &fake);
        assert_eq!(fake.calls(), vec![PowerAction::Shutdown]);
    }

    #[test]
    fn enable_and_disable_rules() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let mut plan = once_plan("2026-06-15T10:30", now);

        // 已经启用时是空操作。
        assert!(!set_enabled(&mut plan, true, now).unwrap());

        // 停用后、到点前可以重新启用。
        assert!(set_enabled(&mut plan, false, now).unwrap());
        assert!(!plan.enabled);
        assert!(set_enabled(&mut plan, true, now + 60).unwrap());
        assert!(plan.enabled);
        assert_eq!(plan.next_run_at, Some(local_ts(2026, 6, 15, 10, 30, 0)));

        // 停用后时间过了再启用 → 明确报错，不改状态。
        assert!(set_enabled(&mut plan, false, now).unwrap());
        let err = set_enabled(&mut plan, true, now + 3600).unwrap_err();
        assert!(err.contains("时间已过去"), "{err}");
        assert!(!plan.enabled);

        // 已执行过的一次性计划不能再次启用。
        let mut fired = once_plan("2026-06-15T10:30", now);
        fired.enabled = false;
        fired.last_fired_at = Some(now + 1800);
        let err = set_enabled(&mut fired, true, now + 1900).unwrap_err();
        assert!(err.contains("已经执行过"), "{err}");

        // 重复计划停用很久后重新启用：下一次从当前时刻重新计算。
        let mut daily = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Daily {
                    time: "09:00".into(),
                },
            ),
            &[],
            now,
        )
        .unwrap();
        set_enabled(&mut daily, false, now).unwrap();
        let later = local_ts(2026, 6, 20, 12, 0, 0);
        set_enabled(&mut daily, true, later).unwrap();
        assert_eq!(daily.next_run_at, Some(local_ts(2026, 6, 21, 9, 0, 0)));
        assert_eq!(daily.last_error, None);
        assert_eq!(daily.expired_at, None);
    }

    #[test]
    fn plans_have_unique_ids_and_remove_reports_missing() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let a = once_plan("2026-06-15T10:30", now);
        let b = once_plan("2026-06-15T10:31", now);
        assert_ne!(a.id, b.id);
        assert!(a.id.starts_with("power-"));

        let mut plans = vec![a.clone(), b.clone()];
        assert!(remove_plan(&mut plans, &a.id).unwrap());
        assert_eq!(plans.len(), 1);
        assert_eq!(plans[0].id, b.id);
        let err = remove_plan(&mut plans, "不存在").unwrap_err();
        assert!(err.contains("找不到"));
    }

    #[test]
    fn corrupt_plan_is_disabled_instead_of_panicking() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let mut plan = once_plan("2026-06-15T10:30", now);
        plan.schedule = PowerSchedule::Daily {
            time: "不是时间".into(),
        };
        let fake = FakeExecutor::default();
        let mut plans = vec![plan];
        let outcome = tick_plans(&mut plans, now, false, &fake);
        assert!(!plans[0].enabled);
        assert!(plans[0].last_error.as_deref().unwrap().contains("无效"));
        assert!(outcome.events[0].message.contains("配置无效"));
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn missing_next_run_is_backfilled_or_expired() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let fake = FakeExecutor::default();

        let mut future = once_plan("2026-06-15T10:30", now);
        future.next_run_at = None;
        let mut plans = vec![future];
        let outcome = tick_plans(&mut plans, now, true, &fake);
        assert!(outcome.changed);
        assert!(plans[0].enabled);
        assert_eq!(plans[0].next_run_at, Some(local_ts(2026, 6, 15, 10, 30, 0)));
        assert!(outcome.events.is_empty());

        let mut past = once_plan("2026-06-15T10:30", now);
        past.next_run_at = None;
        let mut plans = vec![past];
        let outcome = tick_plans(&mut plans, now + 3600, true, &fake);
        assert!(!plans[0].enabled);
        assert_eq!(outcome.events[0].kind, PowerEventKind::Expired);
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn serde_contract_matches_frontend_types() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let plan = create_plan(
            input(
                PowerAction::Restart,
                PowerSchedule::Weekly {
                    time: "07:30".into(),
                    weekdays: vec![1, 3, 5],
                },
            ),
            &[],
            now,
        )
        .unwrap();
        let value = serde_json::to_value(&plan).unwrap();
        assert_eq!(value["action"], "restart");
        assert_eq!(value["enabled"], true);
        assert_eq!(value["createdAt"], now);
        // 2026-06-15 是周一，07:30 已过 → 下一次是周三 07:30。
        assert_eq!(
            value["nextRunAt"].as_i64(),
            Some(local_ts(2026, 6, 17, 7, 30, 0))
        );
        assert_eq!(value["schedule"]["kind"], "weekly");
        assert_eq!(value["schedule"]["time"], "07:30");
        assert_eq!(value["schedule"]["weekdays"], serde_json::json!([1, 3, 5]));
        assert!(value.get("lastFiredAt").is_some());
        assert!(value.get("lastDryRun").is_some());
        assert!(value.get("expiredAt").is_some());

        let parsed: PowerPlanInput = serde_json::from_str(
            r#"{"action":"shutdown","schedule":{"kind":"interval","every":2,"unit":"hours"}}"#,
        )
        .unwrap();
        assert_eq!(
            parsed.schedule,
            PowerSchedule::Interval {
                every: 2,
                unit: IntervalUnit::Hours,
            }
        );

        let once: PowerPlanInput = serde_json::from_str(
            r#"{"action":"shutdown","schedule":{"kind":"once","runAt":"2026-06-15T10:30"}}"#,
        )
        .unwrap();
        assert_eq!(
            once.schedule,
            PowerSchedule::Once {
                run_at: "2026-06-15T10:30".into()
            }
        );

        let event = PowerEvent {
            kind: PowerEventKind::Triggered,
            plan_id: "p1".into(),
            action: PowerAction::Shutdown,
            at: now,
            dry_run: true,
            message: "演练".into(),
            error: None,
        };
        let event_value = serde_json::to_value(&event).unwrap();
        assert_eq!(event_value["kind"], "triggered");
        assert_eq!(event_value["planId"], "p1");
        assert_eq!(event_value["action"], "shutdown");
        assert_eq!(event_value["dryRun"], true);
    }

    #[test]
    fn plan_limit_is_enforced() {
        let now = local_ts(2026, 6, 15, 10, 0, 0);
        let mut plans = Vec::new();
        for i in 0..MAX_POWER_PLANS {
            let mut plan = once_plan("2026-06-15T10:30", now);
            plan.id = format!("p-{i}");
            plans.push(plan);
        }
        let err = create_plan(
            input(
                PowerAction::Shutdown,
                PowerSchedule::Daily {
                    time: "23:00".into(),
                },
            ),
            &plans,
            now,
        )
        .unwrap_err();
        assert!(err.contains("最多保存"));
    }
}
