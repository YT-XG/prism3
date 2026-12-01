//! 蓝牙设备的**通用**电量：Windows PnP 设备属性。
//!
//! 来源是系统为「已连接蓝牙设备」缓存的那份电量（`{104ea319-6ee2-4701-bd47-8ddbf425bbe5}`
//! `pid 2`，一个 `DEVPROP_TYPE_BYTE`）。Windows 在设备连上后会通过标准电池服务
//! （BAS `0x180F` / `0x2A19`）读一份并写进这个属性，所以这里拿到的就是资源管理器
//! 里显示的那份值——**不建立任何 BLE 连接、不发厂商命令**，也就不会和
//! `ble.rs` 的耳机会话抢适配器。
//!
//! 与另外三条路的分工：
//! - `ble.rs`：本平台耳机（私有服务），报左右耳 / 充电仓三档；
//! - `mouse.rs`：雷神 ML903 接收器的私有 feature report；
//! - `wireless.rs`：Logitech HID++ / CompX / 标准 HID feature 字段（2.4G 接收器为主）；
//! - 本模块：**任何把电量报给 Windows 的蓝牙设备**（第三方耳机、手环、手表、部分键鼠）。
//!
//! 只收「有电量读数」的设备：没有读数的节点不当成一台「已连接的设备」，
//! 否则配对过但不在场的设备会一直挂在列表里。**读不到就返回空，绝不落成 0%。**

use std::sync::RwLock;

use serde::Serialize;

/// 一台蓝牙设备的通用电量读数。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothBattery {
    /// 稳定标识：`bt:<MAC 小写去冒号>`。
    pub id: String,
    /// 展示名（Windows 的设备友好名）；取不到时为空串，前端回落到地址。
    pub name: String,
    /// 冒号分隔的 MAC（与 `ble:state` 的 `address` 同格式，便于去重）。
    pub address: String,
    /// `headset` / `earbuds` / `mouse` / `keyboard` / `watch` / `band` / `other`。
    pub kind: String,
    /// 电量百分比；`None` = 未上报（本模块只产出有读数的条目，保留字段与前端契约一致）。
    pub percent: Option<u8>,
    /// 充电状态：Windows 的这个属性不带，恒为 `None`（≠「没在充电」）。
    pub charging: Option<bool>,
    /// 读数来源：`windows`。
    pub source: String,
    /// 百分比是否由电压估算；本来源是系统读数，恒为 `false`。
    pub approx: bool,
    /// 该设备此刻在场（PnP 节点存在）。本模块只产在场设备，恒为 `true`。
    pub connected: bool,
}

/// Tauri 托管的最近一次读数（多窗口共享；事件不缓存，挂载时靠它兜底）。
pub struct BluetoothBatteryState {
    last: RwLock<Vec<BluetoothBattery>>,
}

impl BluetoothBatteryState {
    pub fn new() -> Self {
        Self {
            last: RwLock::new(Vec::new()),
        }
    }

    pub fn current(&self) -> Vec<BluetoothBattery> {
        self.last
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn store(&self, next: Vec<BluetoothBattery>) -> Vec<BluetoothBattery> {
        let mut guard = self
            .last
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = next.clone();
        next
    }
}

impl Default for BluetoothBatteryState {
    fn default() -> Self {
        Self::new()
    }
}

/// 读一轮全部蓝牙设备的通用电量。
///
/// 只是遍历一遍当前在场的设备节点、各读一个属性，毫秒级；不连接设备、不起后台线程。
pub fn read_all() -> Vec<BluetoothBattery> {
    #[cfg(windows)]
    {
        platform::read_pnp()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// 归一化 MAC：12 位十六进制、去掉分隔符与全零地址。
fn normalize_address(value: &str) -> Option<String> {
    let compact: String = value.chars().filter(|c| !matches!(c, ':' | '-')).collect();
    (compact.len() == 12
        && compact.bytes().all(|byte| byte.is_ascii_hexdigit())
        && compact != "000000000000")
        .then(|| compact.to_ascii_uppercase())
}

/// 冒号分隔的 MAC（`001122334455` → `00:11:22:33:44:55`）。
fn colon_address(compact: &str) -> String {
    compact
        .as_bytes()
        .chunks(2)
        .map(|pair| String::from_utf8_lossy(pair).to_string())
        .collect::<Vec<_>>()
        .join(":")
}

/// PnP 实例 ID 里能反解出来的信息。
#[derive(Debug, Clone, PartialEq, Eq)]
struct Instance {
    /// 远端 MAC（大写、无分隔符）。
    address: String,
    /// 是不是低功耗蓝牙节点（`BTHLE` / `BTHLEDEVICE`）。
    ble: bool,
    /// 是不是设备根节点（`DEV_`），只有根节点带设备友好名。
    root: bool,
}

/// 从设备实例 ID 反解远端 MAC 与总线类型。
///
/// 三种真实格式都见过：
/// - `BTHENUM\DEV_001122334455\...`（经典蓝牙根节点）
/// - `BTHLE\DEV_001122334455\...`（低功耗根节点）
/// - `BTHENUM\{0000110E-...}_VID&0001004C_PID&2024\7&...&001122334455_C00000000`（服务节点）
/// - `BTHLEDEVICE\{0000180F-...}_DEV_001122334455\...`
fn parse_instance(instance: &str) -> Option<Instance> {
    let upper = instance.to_ascii_uppercase();
    let mut parts = upper.split('\\');
    let bus = parts.next()?;
    let hardware = parts.next()?;
    let detail = parts.next()?;
    if parts.next().is_some() {
        return None;
    }

    let (remote, ble) = match bus {
        "BTHENUM" | "BTHLE" if hardware.starts_with("DEV_") => (&hardware[4..], bus == "BTHLE"),
        "BTHLEDEVICE" if hardware.starts_with('{') => {
            (hardware.rsplit_once('_')?.1, true)
        }
        "BTHENUM" if hardware.starts_with('{') => {
            let tail = detail.rsplit_once('&')?.1;
            let (address, suffix) = tail.split_once("_C")?;
            if suffix.len() != 8 || !suffix.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return None;
            }
            (address, false)
        }
        _ => return None,
    };

    if remote.len() != 12 {
        return None;
    }
    Some(Instance {
        address: normalize_address(remote)?,
        ble,
        root: hardware.starts_with("DEV_"),
    })
}

/// 按名字猜设备类型（只用于选图标与排序，判断不了就是 `other`）。
fn kind_from_name(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|needle| lower.contains(needle));
    // 先认耳机，再认真它外设：`Buds` 里也带 `bud`，`Mouse` 里也带 `use`，顺序不能反。
    if has(&["airpods", "freebuds", "buds", "earbuds", "耳机", "耳夹", "openfit"]) {
        return "earbuds";
    }
    if has(&["headphone", "headset", "wh-", "wf-", "骨传导", "shokz"]) {
        return "headset";
    }
    if has(&["keyboard", "键盘"]) {
        return "keyboard";
    }
    if has(&["mouse", "鼠标"]) {
        return "mouse";
    }
    if has(&["watch", "手表"]) {
        return "watch";
    }
    if has(&["band", "手环"]) {
        return "band";
    }
    "other"
}

#[cfg(windows)]
mod platform {
    use std::collections::BTreeMap;

    use windows::core::{GUID, PCWSTR};
    use windows::Win32::Devices::DeviceAndDriverInstallation::{
        SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW,
        SetupDiGetDeviceInstanceIdW, SetupDiGetDevicePropertyW, DIGCF_ALLCLASSES, DIGCF_PRESENT,
        HDEVINFO, SP_DEVINFO_DATA,
    };
    use windows::Win32::Devices::Properties::{
        DEVPROPTYPE, DEVPROP_TYPE_BYTE, DEVPROP_TYPE_STRING, DEVPKEY_Device_FriendlyName,
    };
    use windows::Win32::Foundation::DEVPROPKEY;

    use super::{colon_address, kind_from_name, parse_instance, BluetoothBattery};

    /// 系统缓存的那份蓝牙电量：`{104ea319-6ee2-4701-bd47-8ddbf425bbe5} pid 2`。
    const BATTERY: DEVPROPKEY = DEVPROPKEY {
        fmtid: GUID::from_u128(0x104ea319_6ee2_4701_bd47_8ddbf425bbe5),
        pid: 2,
    };

    struct DeviceSet(HDEVINFO);

    impl Drop for DeviceSet {
        fn drop(&mut self) {
            unsafe {
                let _ = SetupDiDestroyDeviceInfoList(self.0);
            }
        }
    }

    fn property(
        set: HDEVINFO,
        data: &SP_DEVINFO_DATA,
        key: &DEVPROPKEY,
    ) -> Option<(DEVPROPTYPE, Vec<u8>)> {
        let mut kind = DEVPROPTYPE::default();
        let mut bytes = [0u8; 512];
        let mut size = 0u32;
        unsafe {
            SetupDiGetDevicePropertyW(
                set,
                data,
                key,
                &mut kind,
                Some(&mut bytes),
                Some(&mut size),
                0,
            )
            .ok()?;
        }
        Some((kind, bytes.get(..size as usize)?.to_vec()))
    }

    /// 设备友好名（根节点才有；服务节点一般没有）。
    fn friendly_name(set: HDEVINFO, data: &SP_DEVINFO_DATA) -> Option<String> {
        let (kind, bytes) = property(set, data, &DEVPKEY_Device_FriendlyName)?;
        if kind != DEVPROP_TYPE_STRING {
            return None;
        }
        let bytes: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        let name = String::from_utf16_lossy(&bytes);
        let name = name.trim();
        (!name.is_empty()).then(|| name.to_string())
    }

    /// 电量属性：单字节、≤100。
    fn battery(set: HDEVINFO, data: &SP_DEVINFO_DATA) -> Option<u8> {
        let (kind, bytes) = property(set, data, &BATTERY)?;
        (kind == DEVPROP_TYPE_BYTE && bytes.len() == 1)
            .then(|| bytes[0])
            .filter(|value| *value <= 100)
    }

    struct Node {
        instance: super::Instance,
        name: Option<String>,
        battery: Option<u8>,
    }

    /// 枚举全部在场的设备节点，按远端 MAC 合并成一台设备。
    pub(super) fn read_pnp() -> Vec<BluetoothBattery> {
        let Ok(set) = (unsafe {
            SetupDiGetClassDevsW(
                None,
                PCWSTR::null(),
                None,
                DIGCF_PRESENT | DIGCF_ALLCLASSES,
            )
        }) else {
            return Vec::new();
        };
        let set = DeviceSet(set);

        let mut nodes: Vec<Node> = Vec::new();
        for index in 0..u32::MAX {
            let mut data = SP_DEVINFO_DATA {
                cbSize: std::mem::size_of::<SP_DEVINFO_DATA>() as u32,
                ..Default::default()
            };
            if unsafe { SetupDiEnumDeviceInfo(set.0, index, &mut data) }.is_err() {
                break;
            }

            let mut text = [0u16; 512];
            let mut size = 0u32;
            if unsafe {
                SetupDiGetDeviceInstanceIdW(set.0, &data, Some(&mut text), Some(&mut size))
            }
            .is_err()
            {
                continue;
            }
            let instance = String::from_utf16_lossy(
                &text[..(size as usize).saturating_sub(1).min(text.len())],
            );
            let Some(instance) = parse_instance(&instance) else {
                continue;
            };

            nodes.push(Node {
                name: instance.root.then(|| friendly_name(set.0, &data)).flatten(),
                battery: battery(set.0, &data),
                instance,
            });
        }

        // 同一台设备会有根节点 + 若干服务节点：电量取最小值（同机型各节点同值，
        // 取最小是遇到「不同节点报不同值」时的保守口径），名字只认根节点。
        let mut merged: BTreeMap<String, (Option<String>, Option<u8>, bool)> = BTreeMap::new();
        for node in nodes {
            let entry = merged
                .entry(node.instance.address.clone())
                .or_insert((None, None, false));
            if entry.0.is_none() {
                entry.0 = node.name;
            }
            if let Some(level) = node.battery {
                entry.1 = Some(entry.1.map_or(level, |value: u8| value.min(level)));
            }
            entry.2 |= node.instance.ble;
        }

        merged
            .into_iter()
            .filter_map(|(address, (name, battery, _ble))| {
                // 只收有读数的设备：没有读数就不是「一台能显示电量的已连接设备」。
                let percent = battery?;
                let display = name.unwrap_or_default();
                Some(BluetoothBattery {
                    id: format!("bt:{}", address.to_ascii_lowercase()),
                    kind: kind_from_name(&display).to_string(),
                    address: colon_address(&address),
                    name: display,
                    percent: Some(percent),
                    charging: None,
                    source: "windows".to_string(),
                    approx: false,
                    connected: true,
                })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_classic_root_and_service_instances() {
        let root = parse_instance(r"BTHENUM\DEV_001122334455\7&2F1B3C4D&0&BLUETOOTHDEVICE_001122334455").unwrap();
        assert_eq!(root.address, "001122334455");
        assert!(!root.ble);
        assert!(root.root);

        let le = parse_instance(r"BTHLE\DEV_001122334455\7&2F1B3C4D&0&BLUETOOTHLE_001122334455").unwrap();
        assert!(le.ble);
        assert!(le.root);

        // 经典蓝牙服务节点：MAC 藏在实例段最后，且带 `_C` 后缀。
        let service = parse_instance(
            r"BTHENUM\{0000110E-0000-1000-8000-00805F9B34FB}_VID&0001004C_PID&2024\7&331D6FF8&0&AABBCCDDEE01_C00000000",
        )
        .unwrap();
        assert_eq!(service.address, "AABBCCDDEE01");
        assert!(!service.ble);
        assert!(!service.root);

        // BLE 服务节点：`BTHLEDEVICE\{服务}_DEV_<MAC>`。
        let ble_service = parse_instance(
            r"BTHLEDEVICE\{0000180F-0000-1000-8000-00805F9B34FB}_DEV_001122334455\8&1A2B3C4D&0&0001",
        )
        .unwrap();
        assert_eq!(ble_service.address, "001122334455");
        assert!(ble_service.ble);
        assert!(!ble_service.root);
    }

    #[test]
    fn rejects_other_devices_and_zero_address() {
        assert!(parse_instance(r"USB\VID_046D&PID_C547\6&1A2B3C4D&0&0000").is_none());
        assert!(parse_instance(r"BTHENUM\DEV_000000000000\7&1&0").is_none());
        assert!(parse_instance(r"BTHENUM\DEV_0011223344\7&1&0").is_none());
    }

    #[test]
    fn classifies_common_device_names() {
        assert_eq!(kind_from_name("AirPods Pro"), "earbuds");
        assert_eq!(kind_from_name("Xiaomi Buds 5"), "earbuds");
        assert_eq!(kind_from_name("WH-1000XM5"), "headset");
        assert_eq!(kind_from_name("OpenRun Pro by Shokz"), "headset");
        assert_eq!(kind_from_name("MX Keys Keyboard"), "keyboard");
        assert_eq!(kind_from_name("MX Anywhere Mouse"), "mouse");
        assert_eq!(kind_from_name("Galaxy Watch6"), "watch");
        assert_eq!(kind_from_name("Mi Smart Band 8"), "band");
        assert_eq!(kind_from_name("未知设备"), "other");
    }

    #[test]
    fn formats_addresses_with_colons() {
        assert_eq!(colon_address("001122334455"), "00:11:22:33:44:55");
        assert_eq!(colon_address("AABBCCDDEEFF"), "AA:BB:CC:DD:EE:FF");
    }
}
