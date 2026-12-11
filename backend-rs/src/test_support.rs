// 属性测试共享支撑：失败不落盘、临时目录自动清理与通用生成器。
use crate::model::{
    ClipboardFileEntry, ClipboardHistoryItem, ClipboardHistorySettings, CollectionItemContent,
};
use proptest::prelude::*;
use proptest::test_runner::Config;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 统一属性测试配置：关闭失败用例持久化，避免源码树残留 `proptest-regressions/`。
pub fn prop_config() -> Config {
    Config {
        failure_persistence: None,
        cases: 64,
        ..Config::default()
    }
}

/// 属性测试临时目录：每个用例独立命名，析构时递归清理。
pub struct TempDir {
    path: PathBuf,
}

impl TempDir {
    pub fn new(label: &str) -> Self {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "clipboard-history-proptest-{label}-{}-{seq}",
            std::process::id()
        ));
        std::fs::create_dir_all(&path).expect("创建属性测试临时目录");
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// 任意 JSON 值，含原型污染键、空值与嵌套结构。
pub fn arb_json_value() -> impl Strategy<Value = serde_json::Value> {
    let leaf = prop_oneof![
        Just(serde_json::Value::Null),
        any::<bool>().prop_map(serde_json::Value::Bool),
        any::<i64>().prop_map(serde_json::Value::from),
        any::<u64>().prop_map(serde_json::Value::from),
        any::<String>().prop_map(serde_json::Value::from),
    ];
    leaf.prop_recursive(3, 32, 6, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..5).prop_map(serde_json::Value::Array),
            prop::collection::vec((arb_object_key(), inner), 0..5).prop_map(|entries| {
                let mut map = serde_json::Map::new();
                for (key, value) in entries {
                    map.insert(key, value);
                }
                serde_json::Value::Object(map)
            }),
        ]
    })
}

fn arb_object_key() -> impl Strategy<Value = String> {
    prop_oneof![
        Just("__proto__".to_string()),
        Just("constructor".to_string()),
        Just("prototype".to_string()),
        Just("nodes".to_string()),
        Just("rootId".to_string()),
        any::<String>(),
    ]
}

fn trimmed_text(min_len: usize) -> impl Strategy<Value = String> {
    any::<String>()
        .prop_map(|value| value.trim().to_string())
        .prop_filter("非空文本", move |value| value.len() >= min_len)
}

fn arb_file_entry() -> impl Strategy<Value = ClipboardFileEntry> {
    (
        trimmed_text(1),
        any::<String>().prop_map(|value| value.trim().to_string()),
        prop_oneof![Just("file"), Just("directory"), Just("unknown")],
        prop::option::of(trimmed_text(1)),
        prop::option::of(any::<u64>()),
        prop::option::of(any::<u64>()),
    )
        .prop_map(|(path, name, kind, extension, size_bytes, modified_at)| {
            let name = if name.is_empty() { path.clone() } else { name };
            ClipboardFileEntry {
                path,
                name,
                kind: kind.to_string(),
                extension,
                size_bytes,
                modified_at,
            }
        })
}

/// 已归一化形态的历史条目：正文非空、时间戳为正、文件条目至少一项。
pub fn arb_history_item() -> impl Strategy<Value = ClipboardHistoryItem> {
    prop_oneof![
        (trimmed_text(1), 1u64..=2_000_000_000_000).prop_map(|(content, time)| ClipboardHistoryItem {
            item_type: "text".to_string(),
            content,
            time,
            path: None,
            files: None,
        }),
        (
            trimmed_text(1),
            1u64..=2_000_000_000_000,
            prop::option::of(trimmed_text(1)),
        )
            .prop_map(|(content, time, path)| ClipboardHistoryItem {
                item_type: "image".to_string(),
                content,
                time,
                path,
                files: None,
            }),
        (
            trimmed_text(1),
            1u64..=2_000_000_000_000,
            prop::collection::vec(arb_file_entry(), 1..4),
        )
            .prop_map(|(content, time, files)| ClipboardHistoryItem {
                item_type: "files".to_string(),
                content,
                time,
                path: None,
                files: Some(files),
            }),
    ]
}

/// 合同范围内的设置值。
pub fn arb_settings() -> impl Strategy<Value = ClipboardHistorySettings> {
    (
        any::<bool>(),
        200u64..=15_000,
        10usize..=1000,
        1u64..=50,
        prop_oneof![
            Just("calm-blue"),
            Just("catppuccin-latte"),
            Just("rose-pine-dawn"),
            Just("nord-night"),
            Just("catppuccin-mocha"),
            Just("solarized-paper"),
            Just("everforest-moss"),
            Just("gruvbox-ember"),
            Just("dracula-neon"),
            Just("kanagawa-wave"),
            Just("radix-graphite"),
        ],
    )
        .prop_map(|(auto_monitor, poll_interval, max_history, collapse_lines, theme)| {
            ClipboardHistorySettings {
                auto_monitor,
                poll_interval,
                max_history,
                collapse_lines,
                theme: theme.to_string(),
            }
        })
}

/// 任意收藏条目正文，覆盖文本、图片与图文混合。
pub fn arb_item_content() -> impl Strategy<Value = CollectionItemContent> {
    prop_oneof![
        trimmed_text(1).prop_map(|text| CollectionItemContent::Text { text }),
        (
            trimmed_text(1),
            any::<String>().prop_map(|value| value.trim().to_string()),
            1u32..1000,
            1u32..1000,
            prop::option::of(any::<String>()),
        )
            .prop_map(|(reference, path, width, height, source_name)| {
                CollectionItemContent::Image {
                    reference,
                    path,
                    mime: "image/png".to_string(),
                    width,
                    height,
                    source_name,
                }
            }),
        (
            trimmed_text(1),
            trimmed_text(1),
            any::<String>().prop_map(|value| value.trim().to_string()),
            1u32..1000,
            1u32..1000,
        )
            .prop_map(|(text, reference, path, width, height)| CollectionItemContent::Mixed {
                text,
                image: crate::model::CollectionImagePart {
                    content_type: "image".to_string(),
                    reference,
                    path,
                    mime: "image/png".to_string(),
                    width,
                    height,
                    source_name: None,
                },
            }),
    ]
}
