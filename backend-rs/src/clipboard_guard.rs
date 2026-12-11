//! 剪贴板防污染守卫。
//!
//! 识别 Quick Bar 取词静音事件与 Windows 标准剪贴板忽略标记，并在单次轮询内
//! 通过剪贴板序列号校验，保证“读取 → 写入历史”之间剪贴板没有被变更，
//! 避免把临时取词内容误记入剪贴板历史。

pub const QUICK_BAR_CLIPBOARD_PEEK_EVENT_NAME: &str = "Local\\FastWindow.QuickBar.ClipboardPeek";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClipboardSkipReason {
    QuickBarPeekActive,
    ExcludedFromMonitor,
    ExcludedFromHistory,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClipboardPollSnapshot {
    sequence_before: u32,
}

/// 检测当前剪贴板是否处于取词静音窗口或带有忽略标记。
pub fn detect_clipboard_skip_reason() -> Option<ClipboardSkipReason> {
    imp::detect_clipboard_skip_reason()
}

pub fn should_skip_clipboard_poll() -> bool {
    detect_clipboard_skip_reason().is_some()
}

pub fn clipboard_sequence_number() -> u32 {
    imp::clipboard_sequence_number()
}

impl ClipboardPollSnapshot {
    /// 轮询开始时取快照：命中忽略标记则返回 `None`，本轮直接跳过。
    pub fn begin() -> Option<Self> {
        if should_skip_clipboard_poll() {
            return None;
        }
        Some(Self {
            sequence_before: clipboard_sequence_number(),
        })
    }

    /// 写入历史前再次校验：忽略标记未出现且序列号未变化才允许提交。
    pub fn is_commit_allowed(&self) -> bool {
        commit_allowed_for(
            detect_clipboard_skip_reason(),
            self.sequence_before,
            clipboard_sequence_number(),
        )
    }
}

fn commit_allowed_for(
    skip_reason: Option<ClipboardSkipReason>,
    sequence_before: u32,
    sequence_after: u32,
) -> bool {
    skip_reason.is_none() && sequence_before == sequence_after
}

#[cfg(windows)]
mod imp {
    use super::{ClipboardSkipReason, QUICK_BAR_CLIPBOARD_PEEK_EVENT_NAME};
    use std::ptr::copy_nonoverlapping;
    use std::sync::OnceLock;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, BOOL, HGLOBAL, HWND, WAIT_OBJECT_0};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable,
        OpenClipboard, RegisterClipboardFormatW,
    };
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    use windows::Win32::System::Threading::{
        OpenEventW, WaitForSingleObject, SYNCHRONIZATION_SYNCHRONIZE,
    };

    const EXCLUDE_FROM_MONITOR_FORMAT_NAME: &str = "ExcludeClipboardContentFromMonitorProcessing";
    const CAN_INCLUDE_IN_HISTORY_FORMAT_NAME: &str = "CanIncludeInClipboardHistory";

    pub fn detect_clipboard_skip_reason() -> Option<ClipboardSkipReason> {
        if is_quick_bar_peek_active() {
            return Some(ClipboardSkipReason::QuickBarPeekActive);
        }
        if is_format_available(exclude_from_monitor_format()) {
            return Some(ClipboardSkipReason::ExcludedFromMonitor);
        }
        let history_format = can_include_in_history_format();
        if is_format_available(history_format)
            && read_clipboard_dword(history_format).map_or(true, |value| value == 0)
        {
            return Some(ClipboardSkipReason::ExcludedFromHistory);
        }
        None
    }

    pub fn clipboard_sequence_number() -> u32 {
        unsafe { GetClipboardSequenceNumber() }
    }

    fn is_quick_bar_peek_active() -> bool {
        is_event_signaled_by_name(QUICK_BAR_CLIPBOARD_PEEK_EVENT_NAME)
    }

    /// 只读探测命名事件是否处于已触发状态。
    ///
    /// 事件不存在时返回 `false`，绝不创建事件；探测过程不阻塞、不获取所有权。
    pub(super) fn is_event_signaled_by_name(name: &str) -> bool {
        let wide_name = wide_null(name);
        let Ok(handle) = (unsafe {
            OpenEventW(
                SYNCHRONIZATION_SYNCHRONIZE,
                BOOL(0),
                PCWSTR(wide_name.as_ptr()),
            )
        }) else {
            return false;
        };
        let signaled = unsafe { WaitForSingleObject(handle, 0) } == WAIT_OBJECT_0;
        let _ = unsafe { CloseHandle(handle) };
        signaled
    }

    fn exclude_from_monitor_format() -> u32 {
        static FORMAT: OnceLock<u32> = OnceLock::new();
        *FORMAT.get_or_init(|| register_clipboard_format(EXCLUDE_FROM_MONITOR_FORMAT_NAME))
    }

    fn can_include_in_history_format() -> u32 {
        static FORMAT: OnceLock<u32> = OnceLock::new();
        *FORMAT.get_or_init(|| register_clipboard_format(CAN_INCLUDE_IN_HISTORY_FORMAT_NAME))
    }

    fn register_clipboard_format(name: &str) -> u32 {
        let wide_name = wide_null(name);
        unsafe { RegisterClipboardFormatW(PCWSTR(wide_name.as_ptr())) }
    }

    fn is_format_available(format: u32) -> bool {
        unsafe { IsClipboardFormatAvailable(format) }.is_ok()
    }

    /// 读取忽略标记格式的 4 字节小端 DWORD 值。
    ///
    /// 返回 `None` 表示打开剪贴板或读取数据失败，调用方按“保守忽略”处理。
    fn read_clipboard_dword(format: u32) -> Option<u32> {
        let _session = ClipboardSession::open()?;
        let handle = unsafe { GetClipboardData(format) }.ok()?;
        let global = HGLOBAL(handle.0);
        if unsafe { GlobalSize(global) } < 4 {
            return None;
        }
        let ptr = unsafe { GlobalLock(global) };
        if ptr.is_null() {
            return None;
        }
        let mut raw = [0u8; 4];
        unsafe {
            copy_nonoverlapping(ptr.cast::<u8>(), raw.as_mut_ptr(), raw.len());
            let _ = GlobalUnlock(global);
        }
        Some(u32::from_le_bytes(raw))
    }

    struct ClipboardSession;

    impl ClipboardSession {
        fn open() -> Option<Self> {
            unsafe { OpenClipboard(HWND::default()) }.ok().map(|_| Self)
        }
    }

    impl Drop for ClipboardSession {
        fn drop(&mut self) {
            let _ = unsafe { CloseClipboard() };
        }
    }

    pub(super) fn wide_null(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }
}

#[cfg(not(windows))]
mod imp {
    use super::ClipboardSkipReason;

    pub fn detect_clipboard_skip_reason() -> Option<ClipboardSkipReason> {
        None
    }

    pub fn clipboard_sequence_number() -> u32 {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commit_allowed_when_no_skip_reason_and_sequence_unchanged() {
        assert!(commit_allowed_for(None, 42, 42));
    }

    #[test]
    fn commit_rejected_when_sequence_changed() {
        assert!(!commit_allowed_for(None, 42, 43));
    }

    #[test]
    fn commit_rejected_for_every_skip_reason() {
        for reason in [
            ClipboardSkipReason::QuickBarPeekActive,
            ClipboardSkipReason::ExcludedFromMonitor,
            ClipboardSkipReason::ExcludedFromHistory,
        ] {
            assert!(!commit_allowed_for(Some(reason), 42, 42));
        }
    }

    #[cfg(windows)]
    mod quick_bar_peek {
        use super::*;
        use std::sync::atomic::{AtomicU32, Ordering};
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::{CloseHandle, BOOL, HANDLE};
        use windows::Win32::System::Threading::{CreateEventW, ResetEvent, SetEvent};

        fn unique_event_name(label: &str) -> String {
            static COUNTER: AtomicU32 = AtomicU32::new(0);
            let id = COUNTER.fetch_add(1, Ordering::Relaxed);
            format!(
                "Local\\FastWindow.ClipboardGuard.Test.{}.{}.{}",
                std::process::id(),
                label,
                id
            )
        }

        fn create_manual_reset_event(name: &str) -> HANDLE {
            let wide_name = imp::wide_null(name);
            unsafe {
                CreateEventW(None, BOOL(1), BOOL(0), PCWSTR(wide_name.as_ptr()))
                    .expect("创建测试事件失败")
            }
        }

        #[test]
        fn missing_event_is_not_signaled() {
            assert!(!imp::is_event_signaled_by_name(&unique_event_name(
                "missing"
            )));
        }

        #[test]
        fn event_signal_transitions_are_detected() {
            let name = unique_event_name("signal");
            let handle = create_manual_reset_event(&name);

            assert!(!imp::is_event_signaled_by_name(&name));
            unsafe { SetEvent(handle) }.expect("设置测试事件失败");
            assert!(imp::is_event_signaled_by_name(&name));
            unsafe { ResetEvent(handle) }.expect("重置测试事件失败");
            assert!(!imp::is_event_signaled_by_name(&name));

            let _ = unsafe { CloseHandle(handle) };
        }
    }
}
