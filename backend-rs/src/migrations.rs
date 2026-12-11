use crate::data_contract::{
    DATA_VERSION, META_FILE_NAME, MIGRATIONS_FILE_NAME, STORAGE_SCHEMA_VERSION,
};
use crate::domain::now_ms;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreMeta {
    pub schema_version: u64,
    pub data_version: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationRecord {
    pub id: String,
    pub from_version: u64,
    pub to_version: u64,
    pub description: String,
    pub applied_at: u64,
}

struct MigrationStep {
    id: &'static str,
    from_version: u64,
    to_version: u64,
    description: &'static str,
    apply: fn(&Path) -> Result<(), String>,
}

const MIGRATION_STEPS: &[MigrationStep] = &[MigrationStep {
    id: "collections-item-content-v2",
    from_version: 1,
    to_version: 2,
    description: "将收藏条目正文升级为显式文本/图片内容模型",
    apply: migrate_collections_item_content_v2,
}];

pub fn ensure_ready(root: &Path) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| format!("创建数据目录失败: {e}"))?;
    let meta = read_meta(root)?;
    if meta.schema_version > STORAGE_SCHEMA_VERSION {
        return Err(format!(
            "数据容器版本过高：当前程序支持 {STORAGE_SCHEMA_VERSION}，数据目录为 {}",
            meta.schema_version
        ));
    }
    if meta.data_version > DATA_VERSION {
        return Err(format!(
            "业务数据版本过高：当前程序支持 {DATA_VERSION}，数据目录为 {}",
            meta.data_version
        ));
    }

    let records = apply_pending_migrations(root, meta.data_version, read_migration_records(root)?)?;
    write_migration_records(root, &records)?;
    write_meta(root)
}

pub fn write_meta(root: &Path) -> Result<(), String> {
    let path = root.join(META_FILE_NAME);
    let mut raw = read_meta_object(&path).unwrap_or_default();
    raw.insert(
        "schemaVersion".to_string(),
        Value::from(STORAGE_SCHEMA_VERSION),
    );
    raw.insert("dataVersion".to_string(), Value::from(DATA_VERSION));
    raw.insert("updatedAt".to_string(), Value::from(now_ms()));
    atomic_write_json(&path, &Value::Object(raw))
}

fn apply_pending_migrations(
    root: &Path,
    from_data_version: u64,
    mut records: Vec<MigrationRecord>,
) -> Result<Vec<MigrationRecord>, String> {
    let mut current_version = from_data_version;
    while current_version < DATA_VERSION {
        let Some(step) = MIGRATION_STEPS
            .iter()
            .find(|step| step.from_version == current_version)
        else {
            return Err(format!(
                "缺少数据迁移步骤：当前数据版本 {current_version}，目标版本 {DATA_VERSION}"
            ));
        };
        if step.to_version <= step.from_version || step.to_version > DATA_VERSION {
            return Err(format!("数据迁移步骤版本无效：{}", step.id));
        }
        (step.apply)(root)?;
        records.push(MigrationRecord {
            id: step.id.to_string(),
            from_version: step.from_version,
            to_version: step.to_version,
            description: step.description.to_string(),
            applied_at: now_ms(),
        });
        current_version = step.to_version;
    }
    Ok(records)
}

fn read_meta(root: &Path) -> Result<StoreMeta, String> {
    let path = root.join(META_FILE_NAME);
    let Some(raw) = read_meta_object(&path) else {
        return Ok(current_meta());
    };
    let schema_version = raw
        .get("schemaVersion")
        .and_then(Value::as_u64)
        .unwrap_or(STORAGE_SCHEMA_VERSION);
    let data_version = raw.get("dataVersion").and_then(Value::as_u64).unwrap_or(1);
    let updated_at = raw.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
    Ok(StoreMeta {
        schema_version,
        data_version,
        updated_at,
    })
}

fn current_meta() -> StoreMeta {
    StoreMeta {
        schema_version: STORAGE_SCHEMA_VERSION,
        data_version: 1,
        updated_at: now_ms(),
    }
}

fn migrate_collections_item_content_v2(root: &Path) -> Result<(), String> {
    let path = root.join("collections.json");
    let Ok(text) = fs::read_to_string(&path) else {
        return Ok(());
    };
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(());
    }

    let mut value: Value =
        serde_json::from_str(trimmed).map_err(|e| format!("解析 collections.json 失败: {e}"))?;
    let Some(doc) = value.as_object_mut() else {
        return Ok(());
    };
    let Some(nodes) = doc.get_mut("nodes").and_then(Value::as_object_mut) else {
        return Ok(());
    };

    for node in nodes.values_mut() {
        let Some(node_obj) = node.as_object_mut() else {
            continue;
        };
        if node_obj.get("type").and_then(Value::as_str) != Some("item") {
            continue;
        }
        let Some(content) = node_obj.get_mut("content") else {
            continue;
        };
        if let Some(content_obj) = content.as_object_mut() {
            if !content_obj.contains_key("type") && content_obj.contains_key("text") {
                content_obj.insert("type".to_string(), Value::from("text"));
            }
            continue;
        }
        let text = content.as_str().unwrap_or_default().trim().to_string();
        *content = serde_json::json!({ "type": "text", "text": text });
    }
    doc.insert("version".to_string(), Value::from(2));
    atomic_write_json(&path, &value)
}

fn read_meta_object(path: &Path) -> Option<Map<String, Value>> {
    let raw = fs::read_to_string(path).ok()?;
    match serde_json::from_str::<Value>(raw.trim()).ok()? {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

fn read_migration_records(root: &Path) -> Result<Vec<MigrationRecord>, String> {
    let path = root.join(MIGRATIONS_FILE_NAME);
    let Ok(text) = fs::read_to_string(&path) else {
        return Ok(Vec::new());
    };
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<MigrationRecord>>(trimmed)
        .map_err(|e| format!("解析迁移日志失败: {e}"))
}

fn write_migration_records(root: &Path, records: &[MigrationRecord]) -> Result<(), String> {
    atomic_write_json(&root.join(MIGRATIONS_FILE_NAME), records)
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
    use crate::data_contract::{DATA_VERSION, MIGRATIONS_FILE_NAME, STORAGE_SCHEMA_VERSION};
    use crate::test_support::{arb_json_value, prop_config, TempDir};
    use proptest::prelude::*;
    use serde_json::{json, Value};

    fn seed_meta(root: &Path, schema_version: u64, data_version: u64) {
        let value = json!({
            "schemaVersion": schema_version,
            "dataVersion": data_version,
            "updatedAt": 1
        });
        fs::write(
            root.join(META_FILE_NAME),
            serde_json::to_string(&value).expect("序列化 meta"),
        )
        .expect("写入 meta");
    }

    fn read_meta_value(root: &Path) -> Value {
        let raw = fs::read_to_string(root.join(META_FILE_NAME)).expect("读取 meta");
        serde_json::from_str(&raw).expect("解析 meta")
    }

    fn read_migration_records(root: &Path) -> Vec<Value> {
        let raw = fs::read_to_string(root.join(MIGRATIONS_FILE_NAME)).expect("读取迁移日志");
        serde_json::from_str(&raw).expect("解析迁移日志")
    }

    #[test]
    fn first_run_migrates_and_later_runs_do_not_duplicate_records() {
        let dir = TempDir::new("migrate-first");
        ensure_ready(dir.path()).expect("首次迁移");
        assert_eq!(read_migration_records(dir.path()).len(), 1);
        assert_eq!(read_meta_value(dir.path())["dataVersion"], DATA_VERSION);

        ensure_ready(dir.path()).expect("再次运行");
        assert_eq!(read_migration_records(dir.path()).len(), 1);
    }

    #[test]
    fn rejects_data_newer_than_program() {
        let dir = TempDir::new("migrate-newer");
        seed_meta(dir.path(), STORAGE_SCHEMA_VERSION + 1, 1);
        let error = ensure_ready(dir.path()).expect_err("容器版本过高必须失败");
        assert!(error.contains("容器版本过高"), "{error}");

        seed_meta(dir.path(), STORAGE_SCHEMA_VERSION, DATA_VERSION + 1);
        let error = ensure_ready(dir.path()).expect_err("业务数据版本过高必须失败");
        assert!(error.contains("业务数据版本过高"), "{error}");
    }

    #[test]
    fn corrupt_meta_falls_back_to_legacy_defaults() {
        let dir = TempDir::new("migrate-bad-meta");
        fs::write(dir.path().join(META_FILE_NAME), b"{not-json").expect("写入损坏 meta");
        ensure_ready(dir.path()).expect("损坏 meta 应按旧版默认值继续");
        assert_eq!(read_meta_value(dir.path())["dataVersion"], DATA_VERSION);
    }

    #[test]
    fn corrupt_migration_log_fails_fast() {
        let dir = TempDir::new("migrate-bad-log");
        seed_meta(dir.path(), STORAGE_SCHEMA_VERSION, 1);
        fs::write(dir.path().join(MIGRATIONS_FILE_NAME), b"not-json").expect("写入损坏迁移日志");
        let error = ensure_ready(dir.path()).expect_err("损坏迁移日志必须失败");
        assert!(error.contains("解析迁移日志失败"), "{error}");
    }

    #[test]
    fn migrates_legacy_string_item_content() {
        let dir = TempDir::new("migrate-legacy-content");
        let raw = json!({
            "version": 1,
            "rootId": "root",
            "nodes": {
                "root": {"type": "folder", "name": "收藏夹", "children": ["item"], "createdAt": 1, "updatedAt": 1},
                "item": {"type": "item", "title": "T", "content": "  legacy  ", "createdAt": 1, "updatedAt": 1}
            }
        });
        fs::write(
            dir.path().join("collections.json"),
            serde_json::to_string(&raw).expect("序列化收藏"),
        )
        .expect("写入收藏");
        seed_meta(dir.path(), STORAGE_SCHEMA_VERSION, 1);
        ensure_ready(dir.path()).expect("迁移旧正文");

        let value: Value = serde_json::from_str(
            &fs::read_to_string(dir.path().join("collections.json")).expect("读取收藏"),
        )
        .expect("解析收藏");
        assert_eq!(value["version"], 2);
        assert_eq!(value["nodes"]["item"]["content"]["type"], "text");
        assert_eq!(value["nodes"]["item"]["content"]["text"], "legacy");
    }

    #[test]
    fn empty_collections_file_is_tolerated() {
        let dir = TempDir::new("migrate-empty-collections");
        fs::write(dir.path().join("collections.json"), b"").expect("写入空收藏");
        seed_meta(dir.path(), STORAGE_SCHEMA_VERSION, 1);
        ensure_ready(dir.path()).expect("空收藏文件应被容忍");
        assert_eq!(read_meta_value(dir.path())["dataVersion"], DATA_VERSION);
    }

    proptest! {
        #![proptest_config(prop_config())]

        #[test]
        fn arbitrary_valid_collections_json_is_accepted(value in arb_json_value()) {
            let dir = TempDir::new("migrate-json");
            fs::write(
                dir.path().join("collections.json"),
                serde_json::to_string(&value).expect("序列化任意收藏"),
            )
            .expect("写入任意收藏");
            seed_meta(dir.path(), STORAGE_SCHEMA_VERSION, 1);
            let result = ensure_ready(dir.path());
            prop_assert!(result.is_ok(), "任意合法 JSON 不应导致迁移失败：{:?}", result.err());
            let written = fs::read_to_string(dir.path().join("collections.json")).expect("读取迁移结果");
            let parsed: Value = serde_json::from_str(&written).expect("迁移结果仍须是合法 JSON");
            prop_assert!(parsed.is_object() || parsed.is_array() || parsed.is_string() || parsed.is_boolean() || parsed.is_number() || parsed.is_null());
            prop_assert_eq!(&read_meta_value(dir.path())["dataVersion"], &Value::from(DATA_VERSION));
        }

        #[test]
        fn arbitrary_migration_log_bytes_never_panic(bytes in prop::collection::vec(any::<u8>(), 0..64)) {
            let dir = TempDir::new("migrate-bytes");
            seed_meta(dir.path(), STORAGE_SCHEMA_VERSION, 1);
            fs::write(dir.path().join(MIGRATIONS_FILE_NAME), &bytes).expect("写入任意迁移日志");
            match ensure_ready(dir.path()) {
                Ok(()) => {}
                Err(error) => prop_assert!(error.contains("解析迁移日志失败"), "意外错误：{error}"),
            }
        }
    }
}
