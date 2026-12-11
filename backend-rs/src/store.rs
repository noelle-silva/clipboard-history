use crate::domain::{
    ensure_collections, normalize_deleted_map, normalize_history_items, normalize_settings,
};
use crate::migrations;
use crate::model::{
    ClipboardHistoryItem, ClipboardHistorySettings, CollectionsDoc, DeletedHistoryMap,
};
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

pub struct Store {
    root: PathBuf,
}

impl Store {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn ensure_ready(&self) -> Result<(), String> {
        migrations::ensure_ready(&self.root)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn load_settings(&self) -> ClipboardHistorySettings {
        normalize_settings(self.read_value("settings"))
    }

    pub fn save_settings(&self, settings: &ClipboardHistorySettings) -> Result<(), String> {
        self.write_key("settings", settings)
    }

    pub fn load_history(&self, limit: usize) -> Vec<ClipboardHistoryItem> {
        normalize_history_items(self.read_value("history"), limit)
    }

    pub fn save_history(&self, history: &[ClipboardHistoryItem]) -> Result<(), String> {
        self.write_key("history", history)
    }

    pub fn load_deleted(&self) -> DeletedHistoryMap {
        normalize_deleted_map(self.read_value("deletedHistory"))
    }

    pub fn save_deleted(&self, deleted: &DeletedHistoryMap) -> Result<(), String> {
        self.write_key("deletedHistory", deleted)
    }

    pub fn load_collections(&self) -> CollectionsDoc {
        ensure_collections(self.read_value("collections"))
    }

    pub fn save_collections(&self, collections: &CollectionsDoc) -> Result<(), String> {
        self.write_key("collections", collections)
    }

    pub fn load_recent_folders(&self) -> Vec<String> {
        match self.read_value("recentFolders") {
            Some(Value::Array(list)) => list
                .into_iter()
                .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                .collect(),
            _ => Vec::new(),
        }
    }

    pub fn save_recent_folders(&self, recent: &[String]) -> Result<(), String> {
        self.write_key("recentFolders", recent)
    }

    fn key_path(&self, key: &str) -> PathBuf {
        self.root.join(format!("{key}.json"))
    }

    fn read_value(&self, key: &str) -> Option<Value> {
        let raw = fs::read_to_string(self.key_path(key)).ok()?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        serde_json::from_str(trimmed).ok()
    }

    fn write_key<T: Serialize + ?Sized>(&self, key: &str, value: &T) -> Result<(), String> {
        let path = self.key_path(key);
        atomic_write_json(&path, value)?;
        self.write_meta()
    }

    fn write_meta(&self) -> Result<(), String> {
        migrations::write_meta(&self.root)
    }
}

fn atomic_write_json<T: Serialize + ?Sized>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let temp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let text =
        serde_json::to_string_pretty(value).map_err(|e| format!("序列化 JSON 失败: {e}"))? + "\n";
    fs::write(&temp, text).map_err(|e| format!("写入临时文件失败: {e}"))?;
    fs::rename(&temp, path).map_err(|e| format!("替换数据文件失败: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data_contract::{DATA_VERSION, META_FILE_NAME, STORAGE_SCHEMA_VERSION};
    use crate::domain::{create_folder, ensure_collections, now_ms};
    use crate::test_support::{arb_history_item, arb_settings, prop_config, TempDir};
    use proptest::prelude::*;
    use serde_json::Value;
    use std::collections::BTreeMap;

    fn new_store(dir: &TempDir) -> Store {
        let store = Store::new(dir.path().to_path_buf());
        store.ensure_ready().expect("初始化数据目录");
        store
    }

    #[test]
    fn load_missing_files_returns_contract_defaults() {
        let dir = TempDir::new("store-empty");
        let store = Store::new(dir.path().to_path_buf());
        assert_eq!(store.load_settings(), crate::domain::default_settings());
        assert!(store.load_history(50).is_empty());
        assert!(store.load_deleted().is_empty());
        assert!(store.load_recent_folders().is_empty());
        let collections = store.load_collections();
        assert_eq!(collections.root_id, "root");
        assert!(collections.nodes.contains_key("root"));
    }

    #[test]
    fn ensure_ready_creates_meta_and_corrupt_files_are_ignored() {
        let dir = TempDir::new("store-corrupt");
        let store = new_store(&dir);
        let meta = std::fs::read_to_string(dir.path().join(META_FILE_NAME)).expect("读取 meta");
        let value: Value = serde_json::from_str(&meta).expect("解析 meta");
        assert_eq!(value["schemaVersion"], STORAGE_SCHEMA_VERSION);
        assert_eq!(value["dataVersion"], DATA_VERSION);

        std::fs::write(dir.path().join("history.json"), b"{not-json").expect("写入损坏历史");
        std::fs::write(dir.path().join("recentFolders.json"), b"{\"a\":1}").expect("写入异常最近收藏夹");
        assert!(store.load_history(50).is_empty());
        assert!(store.load_recent_folders().is_empty());
    }

    #[test]
    fn save_operations_leave_no_temporary_files() {
        let dir = TempDir::new("store-atomic");
        let store = new_store(&dir);
        store
            .save_settings(&crate::domain::default_settings())
            .expect("保存设置");
        store.save_history(&[]).expect("保存历史");
        store.save_deleted(&BTreeMap::new()).expect("保存删除表");
        store
            .save_collections(&ensure_collections(None))
            .expect("保存收藏夹");
        store.save_recent_folders(&[]).expect("保存最近收藏夹");
        for entry in std::fs::read_dir(dir.path()).expect("读取数据目录") {
            let name = entry.expect("目录项").file_name().to_string_lossy().to_string();
            assert!(!name.contains(".tmp"), "不允许残留临时文件：{name}");
        }
    }

    proptest! {
        #![proptest_config(prop_config())]

        #[test]
        fn history_roundtrips_through_disk(items in prop::collection::vec(arb_history_item(), 0..20)) {
            let dir = TempDir::new("store-history");
            let store = new_store(&dir);
            let expected = crate::domain::normalize_history_items(
                Some(serde_json::to_value(&items).expect("序列化历史")),
                1000,
            );
            store.save_history(&items).expect("保存历史");
            prop_assert_eq!(store.load_history(1000), expected);
        }

        #[test]
        fn settings_roundtrip_through_disk(settings in arb_settings()) {
            let dir = TempDir::new("store-settings");
            let store = new_store(&dir);
            store.save_settings(&settings).expect("保存设置");
            prop_assert_eq!(store.load_settings(), settings);
        }

        #[test]
        fn deleted_map_roundtrips_recent_values(offsets in prop::collection::vec(0u64..3_600_000, 0..20)) {
            let dir = TempDir::new("store-deleted");
            let store = new_store(&dir);
            let base = now_ms();
            let map: BTreeMap<String, u64> = offsets
                .iter()
                .enumerate()
                .map(|(index, offset)| (format!("text\nk{index}"), base.saturating_sub(*offset).max(1)))
                .collect();
            store.save_deleted(&map).expect("保存删除表");
            prop_assert_eq!(store.load_deleted(), map);
        }

        #[test]
        fn collections_roundtrip_through_disk(folder_count in 1usize..8) {
            let dir = TempDir::new("store-collections");
            let store = new_store(&dir);
            let mut collections = ensure_collections(None);
            let root_id = collections.root_id.clone();
            for index in 0..folder_count {
                create_folder(&mut collections, &root_id, &format!("F{index}"));
            }
            store
                .save_collections(&collections)
                .expect("保存收藏夹");
            prop_assert_eq!(store.load_collections(), collections);
        }

        #[test]
        fn recent_folders_roundtrip_through_disk(entries in prop::collection::vec(any::<String>(), 0..10)) {
            let dir = TempDir::new("store-recent");
            let store = new_store(&dir);
            store.save_recent_folders(&entries).expect("保存最近收藏夹");
            prop_assert_eq!(store.load_recent_folders(), entries);
        }
    }
}
