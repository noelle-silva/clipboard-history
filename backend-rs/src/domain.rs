use crate::model::{
    ClipboardFileEntry, ClipboardHistoryItem, ClipboardHistorySettings, CollectionItemContent,
    CollectionNode, CollectionsDoc, DeletedHistoryMap, InternalCopyMarker,
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static ID_SEQ: AtomicU64 = AtomicU64::new(0);
const DEFAULT_THEME_ID: &str = "calm-blue";
const THEME_IDS: [&str; 11] = [
    "calm-blue",
    "catppuccin-latte",
    "rose-pine-dawn",
    "nord-night",
    "catppuccin-mocha",
    "solarized-paper",
    "everforest-moss",
    "gruvbox-ember",
    "dracula-neon",
    "kanagawa-wave",
    "radix-graphite",
];

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|v| v.as_millis() as u64)
        .unwrap_or(0)
}

pub fn make_id() -> String {
    let now = now_ms();
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{now}-{seq:x}")
}

pub fn default_settings() -> ClipboardHistorySettings {
    ClipboardHistorySettings {
        auto_monitor: true,
        poll_interval: 1000,
        max_history: 50,
        collapse_lines: 6,
        theme: DEFAULT_THEME_ID.to_string(),
    }
}

pub fn normalize_settings(raw: Option<Value>) -> ClipboardHistorySettings {
    let mut out = default_settings();
    let Some(Value::Object(map)) = raw else {
        return out;
    };
    if let Some(v) = map.get("autoMonitor") {
        out.auto_monitor = !matches!(v, Value::Bool(false));
    }
    if let Some(v) = map.get("pollInterval").and_then(Value::as_u64) {
        out.poll_interval = v.clamp(200, 15_000);
    }
    if let Some(v) = map.get("maxHistory").and_then(Value::as_u64) {
        out.max_history = (v as usize).clamp(10, 1000);
    }
    if let Some(v) = map.get("collapseLines").and_then(Value::as_u64) {
        out.collapse_lines = v.clamp(1, 50);
    }
    if let Some(v) = map.get("theme").and_then(Value::as_str).map(str::trim) {
        if THEME_IDS.contains(&v) {
            out.theme = v.to_string();
        }
    }
    out
}

pub fn history_uniq_key(item: &ClipboardHistoryItem) -> String {
    format!("{}\n{}", item.item_type, item.content)
}

pub fn normalize_history_item(raw: &Value, fallback_now: u64) -> Option<ClipboardHistoryItem> {
    let obj = raw.as_object()?;
    let item_type = match obj.get("type").and_then(Value::as_str) {
        Some("image") => "image",
        Some("files") => "files",
        _ => "text",
    };
    let mut content = obj
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let files = if item_type == "files" {
        let entries = normalize_file_entries(obj.get("files"));
        if content.is_empty() {
            content = entries
                .iter()
                .map(|entry| entry.path.as_str())
                .collect::<Vec<_>>()
                .join("\n");
        }
        Some(entries)
    } else {
        None
    };
    if content.is_empty() {
        return None;
    }
    if item_type == "files" && files.as_ref().map(|value| value.is_empty()).unwrap_or(true) {
        return None;
    }
    let time = obj
        .get("time")
        .and_then(Value::as_u64)
        .filter(|v| *v > 0)
        .unwrap_or(fallback_now);
    let path = obj
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .filter(|_| item_type == "image");
    Some(ClipboardHistoryItem {
        item_type: item_type.to_string(),
        content,
        time,
        path,
        files,
    })
}

fn normalize_file_entries(raw: Option<&Value>) -> Vec<ClipboardFileEntry> {
    let Some(Value::Array(list)) = raw else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in list {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let path = obj.get("path").and_then(Value::as_str).unwrap_or("").trim();
        if path.is_empty() || !seen.insert(path.to_ascii_lowercase()) {
            continue;
        }
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(path)
            .to_string();
        let kind = match obj.get("kind").and_then(Value::as_str).unwrap_or("file") {
            "directory" => "directory",
            "unknown" => "unknown",
            _ => "file",
        };
        out.push(ClipboardFileEntry {
            path: path.to_string(),
            name,
            kind: kind.to_string(),
            extension: obj
                .get("extension")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToOwned::to_owned),
            size_bytes: obj.get("sizeBytes").and_then(Value::as_u64),
            modified_at: obj.get("modifiedAt").and_then(Value::as_u64),
        });
        if out.len() >= 256 {
            break;
        }
    }
    out
}

pub fn normalize_history_items(raw: Option<Value>, limit: usize) -> Vec<ClipboardHistoryItem> {
    let now = now_ms();
    let mut out = Vec::new();
    if limit == 0 {
        return out;
    }
    let mut seen = HashSet::new();
    let Some(Value::Array(list)) = raw else {
        return out;
    };
    for item in list {
        let Some(normalized) = normalize_history_item(&item, now) else {
            continue;
        };
        let key = history_uniq_key(&normalized);
        if seen.insert(key) {
            out.push(normalized);
        }
        if out.len() >= limit {
            break;
        }
    }
    out
}

pub fn merge_history_items(
    primary: Vec<ClipboardHistoryItem>,
    secondary: Vec<ClipboardHistoryItem>,
    limit: usize,
) -> Vec<ClipboardHistoryItem> {
    let mut map: HashMap<String, ClipboardHistoryItem> = HashMap::new();
    for item in primary.into_iter().chain(secondary) {
        if item.content.trim().is_empty() {
            continue;
        }
        let key = history_uniq_key(&item);
        let replace = map
            .get(&key)
            .map(|prev| item.time > prev.time)
            .unwrap_or(true);
        if replace {
            map.insert(key, item);
        }
    }
    let mut values = map.into_values().collect::<Vec<_>>();
    values.sort_by_key(|item| std::cmp::Reverse(item.time));
    values.truncate(limit);
    values
}

pub fn normalize_deleted_map(raw: Option<Value>) -> DeletedHistoryMap {
    let now = now_ms();
    let cutoff = now.saturating_sub(30 * 24 * 60 * 60 * 1000);
    let mut out = BTreeMap::new();
    let Some(Value::Object(map)) = raw else {
        return out;
    };
    for (k, v) in map {
        let Some(ts) = v.as_u64() else { continue };
        if ts > 0 && ts >= cutoff {
            out.insert(k, ts);
        }
    }
    if out.len() <= 800 {
        return out;
    }
    let mut entries = out.into_iter().collect::<Vec<_>>();
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.1));
    entries.truncate(800);
    entries.into_iter().collect()
}

pub fn is_deleted(item: &ClipboardHistoryItem, deleted: &DeletedHistoryMap) -> bool {
    let deleted_at = deleted.get(&history_uniq_key(item)).copied().unwrap_or(0);
    deleted_at > 0 && item.time <= deleted_at
}

fn empty_collections_doc() -> CollectionsDoc {
    let now = now_ms();
    let root_id = "root".to_string();
    let mut nodes = BTreeMap::new();
    nodes.insert(
        root_id.clone(),
        CollectionNode::Folder {
            id: root_id.clone(),
            name: "收藏夹".to_string(),
            children: Vec::new(),
            created_at: now,
            updated_at: now,
        },
    );
    CollectionsDoc {
        version: 2,
        root_id,
        nodes,
    }
}

/// 归一化收藏结构为「以 rootId 为根的单根树」：
/// 子引用去重、丢弃悬空引用与非首父引用，不可达节点整体剔除。
pub fn ensure_collections(raw: Option<Value>) -> CollectionsDoc {
    let Some(value) = raw else {
        return empty_collections_doc();
    };
    let value = normalize_collections_value(value);
    let Ok(doc) = serde_json::from_value::<CollectionsDoc>(value) else {
        return empty_collections_doc();
    };
    sanitize_collections_doc(doc)
}

fn sanitize_collections_doc(doc: CollectionsDoc) -> CollectionsDoc {
    let root_id = doc.root_id.clone();
    let source = doc.nodes;
    if !matches!(source.get(&root_id), Some(CollectionNode::Folder { .. })) {
        return empty_collections_doc();
    }

    let mut reachable = HashSet::new();
    let mut parent_of: HashMap<String, String> = HashMap::new();
    let mut queue = VecDeque::new();
    reachable.insert(root_id.clone());
    queue.push_back(root_id.clone());
    while let Some(folder_id) = queue.pop_front() {
        let Some(CollectionNode::Folder { children, .. }) = source.get(&folder_id) else {
            continue;
        };
        for child in children {
            if !source.contains_key(child) || reachable.contains(child) {
                continue;
            }
            reachable.insert(child.clone());
            parent_of.insert(child.clone(), folder_id.clone());
            queue.push_back(child.clone());
        }
    }

    let mut nodes = BTreeMap::new();
    for (id, node) in source {
        if !reachable.contains(&id) {
            continue;
        }
        let normalized = match node {
            CollectionNode::Folder {
                name,
                children,
                created_at,
                updated_at,
                ..
            } => {
                let mut seen = HashSet::new();
                CollectionNode::Folder {
                    id: id.clone(),
                    name,
                    children: children
                        .into_iter()
                        .filter(|child| {
                            parent_of.get(child) == Some(&id) && seen.insert(child.clone())
                        })
                        .collect(),
                    created_at,
                    updated_at,
                }
            }
            CollectionNode::Item {
                title,
                content,
                created_at,
                updated_at,
                ..
            } => CollectionNode::Item {
                id: id.clone(),
                title,
                content,
                created_at,
                updated_at,
            },
        };
        nodes.insert(id, normalized);
    }

    CollectionsDoc {
        version: 2,
        root_id,
        nodes,
    }
}

fn normalize_collections_value(mut value: Value) -> Value {
    let Some(doc) = value.as_object_mut() else {
        return value;
    };
    if doc.get("version").and_then(Value::as_u64).unwrap_or(1) < 2 {
        doc.insert("version".to_string(), Value::from(2));
    }
    let Some(nodes) = doc.get_mut("nodes").and_then(Value::as_object_mut) else {
        return value;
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
        *content = json!({ "type": "text", "text": text });
    }
    value
}

pub fn get_node<'a>(doc: &'a CollectionsDoc, id: &str) -> Option<&'a CollectionNode> {
    doc.nodes.get(id)
}

fn get_node_mut<'a>(doc: &'a mut CollectionsDoc, id: &str) -> Option<&'a mut CollectionNode> {
    doc.nodes.get_mut(id)
}

pub fn is_folder(doc: &CollectionsDoc, id: &str) -> bool {
    matches!(get_node(doc, id), Some(CollectionNode::Folder { .. }))
}

fn build_parent_map(doc: &CollectionsDoc) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for (id, node) in &doc.nodes {
        if let CollectionNode::Folder { children, .. } = node {
            for child in children {
                map.insert(child.clone(), id.clone());
            }
        }
    }
    map
}

pub fn can_move_into(doc: &CollectionsDoc, target_folder_id: &str, moving_id: &str) -> bool {
    if !is_folder(doc, target_folder_id) || target_folder_id == moving_id {
        return false;
    }
    let parent = build_parent_map(doc);
    let mut cur = target_folder_id.to_string();
    while !cur.is_empty() {
        if cur == moving_id {
            return false;
        }
        cur = parent.get(&cur).cloned().unwrap_or_default();
    }
    true
}

fn remove_child(doc: &mut CollectionsDoc, parent_id: &str, child_id: &str) {
    if let Some(CollectionNode::Folder {
        children,
        updated_at,
        ..
    }) = get_node_mut(doc, parent_id)
    {
        children.retain(|id| id != child_id);
        *updated_at = now_ms();
    }
}

fn insert_child(doc: &mut CollectionsDoc, parent_id: &str, child_id: &str, index: Option<usize>) {
    if let Some(CollectionNode::Folder {
        children,
        updated_at,
        ..
    }) = get_node_mut(doc, parent_id)
    {
        children.retain(|id| id != child_id);
        let at = index.unwrap_or(children.len()).min(children.len());
        children.insert(at, child_id.to_string());
        *updated_at = now_ms();
    }
}

fn find_parent_id(doc: &CollectionsDoc, child_id: &str) -> Option<String> {
    build_parent_map(doc).get(child_id).cloned()
}

pub fn create_folder(doc: &mut CollectionsDoc, parent_id: &str, name: &str) {
    if !is_folder(doc, parent_id) {
        return;
    }
    let now = now_ms();
    let id = make_id();
    let safe_name = name.trim();
    doc.nodes.insert(
        id.clone(),
        CollectionNode::Folder {
            id: id.clone(),
            name: if safe_name.is_empty() {
                "未命名收藏夹"
            } else {
                safe_name
            }
            .to_string(),
            children: Vec::new(),
            created_at: now,
            updated_at: now,
        },
    );
    insert_child(doc, parent_id, &id, None);
}

pub fn create_item_with_content(
    doc: &mut CollectionsDoc,
    parent_id: &str,
    title: &str,
    content: CollectionItemContent,
) {
    if !is_folder(doc, parent_id) {
        return;
    }
    let now = now_ms();
    let id = make_id();
    let title = normalize_item_title(title);
    doc.nodes.insert(
        id.clone(),
        CollectionNode::Item {
            id: id.clone(),
            title,
            content,
            created_at: now,
            updated_at: now,
        },
    );
    insert_child(doc, parent_id, &id, None);
}

pub fn update_folder_name(doc: &mut CollectionsDoc, folder_id: &str, name: &str) {
    if let Some(CollectionNode::Folder {
        name: folder_name,
        updated_at,
        ..
    }) = get_node_mut(doc, folder_id)
    {
        let safe = name.trim();
        *folder_name = if safe.is_empty() {
            "未命名收藏夹"
        } else {
            safe
        }
        .to_string();
        *updated_at = now_ms();
    }
}

pub fn update_item_content(
    doc: &mut CollectionsDoc,
    item_id: &str,
    title: &str,
    content: CollectionItemContent,
) {
    let Some(CollectionNode::Item {
        title: item_title,
        content: item_content,
        updated_at,
        ..
    }) = get_node_mut(doc, item_id)
    else {
        return;
    };
    *item_title = normalize_item_title(title);
    *item_content = content;
    *updated_at = now_ms();
}

pub fn move_node(
    doc: &mut CollectionsDoc,
    moving_id: &str,
    to_parent_id: &str,
    to_index: Option<usize>,
) {
    if !can_move_into(doc, to_parent_id, moving_id) {
        return;
    }
    let Some(from_parent_id) = find_parent_id(doc, moving_id) else {
        return;
    };
    remove_child(doc, &from_parent_id, moving_id);
    insert_child(doc, to_parent_id, moving_id, to_index);
}

fn delete_node_recursive(doc: &mut CollectionsDoc, node_id: &str) {
    let children = match doc.nodes.get(node_id) {
        Some(CollectionNode::Folder { children, .. }) => children.clone(),
        _ => Vec::new(),
    };
    for child in children {
        delete_node_recursive(doc, &child);
    }
    doc.nodes.remove(node_id);
}

pub fn delete_node(doc: &mut CollectionsDoc, node_id: &str) {
    if node_id.is_empty() || node_id == doc.root_id {
        return;
    }
    if let Some(parent_id) = find_parent_id(doc, node_id) {
        remove_child(doc, &parent_id, node_id);
    }
    delete_node_recursive(doc, node_id);
}

pub fn copy_item(doc: &mut CollectionsDoc, item_id: &str, to_parent_id: &str) {
    let Some(CollectionNode::Item { title, content, .. }) = doc.nodes.get(item_id).cloned() else {
        return;
    };
    create_item_with_content(doc, to_parent_id, &title, content);
}

fn normalize_item_title(title: &str) -> String {
    title.trim().to_string()
}

pub fn empty_internal_copy() -> InternalCopyMarker {
    InternalCopyMarker {
        item_type: String::new(),
        at: 0,
    }
}

pub fn internal_copy(item_type: &str) -> InternalCopyMarker {
    InternalCopyMarker {
        item_type: item_type.to_string(),
        at: now_ms(),
    }
}

pub fn within_internal_window(marker: &InternalCopyMarker, poll_interval: u64) -> bool {
    marker.at > 0 && now_ms().saturating_sub(marker.at) < poll_interval.saturating_mul(2).max(1500)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{arb_history_item, arb_json_value, prop_config, TempDir};
    use proptest::prelude::*;
    use serde_json::json;

    fn folder_ids(doc: &CollectionsDoc) -> Vec<String> {
        doc.nodes
            .iter()
            .filter(|(_, node)| matches!(node, CollectionNode::Folder { .. }))
            .map(|(id, _)| id.clone())
            .collect()
    }

    fn folder_children(doc: &CollectionsDoc, folder_id: &str) -> Vec<String> {
        match doc.nodes.get(folder_id) {
            Some(CollectionNode::Folder { children, .. }) => children.clone(),
            _ => Vec::new(),
        }
    }

    fn find_folder_by_name(doc: &CollectionsDoc, name: &str) -> Option<String> {
        doc.nodes.iter().find_map(|(id, node)| match node {
            CollectionNode::Folder {
                name: node_name, ..
            } if node_name == name => Some(id.clone()),
            _ => None,
        })
    }

    fn assert_tree_invariants(doc: &CollectionsDoc) {
        assert_eq!(doc.version, 2);
        assert!(matches!(
            doc.nodes.get(&doc.root_id),
            Some(CollectionNode::Folder { .. })
        ));
        let mut reachable: HashSet<String> = HashSet::new();
        let mut parent_count: HashMap<String, usize> = HashMap::new();
        let mut queue = VecDeque::new();
        reachable.insert(doc.root_id.clone());
        queue.push_back(doc.root_id.clone());
        while let Some(folder_id) = queue.pop_front() {
            let Some(CollectionNode::Folder { children, .. }) = doc.nodes.get(&folder_id) else {
                continue;
            };
            let mut unique = HashSet::new();
            for child in children {
                assert!(unique.insert(child.clone()), "兄弟节点 id 必须唯一");
                assert!(doc.nodes.contains_key(child), "子引用必须存在");
                let count = parent_count.entry(child.clone()).or_insert(0);
                *count += 1;
                assert_eq!(*count, 1, "每个节点只允许一个父节点");
                if reachable.insert(child.clone()) {
                    queue.push_back(child.clone());
                }
            }
        }
        assert_eq!(reachable.len(), doc.nodes.len(), "全部节点必须自根可达");
        assert!(
            !parent_count.contains_key(&doc.root_id),
            "根节点不允许有父节点"
        );
    }

    #[derive(Clone, Debug)]
    enum Op {
        CreateFolder { parent: usize, name: String },
        CreateItem { parent: usize, title: String },
        Rename { target: usize, name: String },
        Move { moving: usize, target: usize },
        Delete { target: usize },
    }

    fn arb_op() -> impl Strategy<Value = Op> {
        prop_oneof![
            (0usize..20, any::<String>())
                .prop_map(|(parent, name)| Op::CreateFolder { parent, name }),
            (0usize..20, any::<String>())
                .prop_map(|(parent, title)| Op::CreateItem { parent, title }),
            (0usize..20, any::<String>())
                .prop_map(|(target, name)| Op::Rename { target, name }),
            (0usize..20, 0usize..20).prop_map(|(moving, target)| Op::Move { moving, target }),
            (0usize..20).prop_map(|target| Op::Delete { target }),
        ]
    }

    fn apply_op(doc: &mut CollectionsDoc, op: &Op) {
        let folders = folder_ids(doc);
        let movable: Vec<String> = doc
            .nodes
            .keys()
            .filter(|id| **id != doc.root_id)
            .cloned()
            .collect();
        match op {
            Op::CreateFolder { parent, name } => {
                let parent_id = &folders[parent % folders.len()];
                let before = doc.nodes.len();
                create_folder(doc, parent_id, name);
                assert_eq!(doc.nodes.len(), before + 1);
            }
            Op::CreateItem { parent, title } => {
                let parent_id = &folders[parent % folders.len()];
                let before = doc.nodes.len();
                create_item_with_content(
                    doc,
                    parent_id,
                    title,
                    CollectionItemContent::Text {
                        text: "属性测试内容".to_string(),
                    },
                );
                assert_eq!(doc.nodes.len(), before + 1);
            }
            Op::Rename { target, name } => {
                let folder_id = &folders[target % folders.len()];
                update_folder_name(doc, folder_id, name);
                let renamed = name.trim();
                if let Some(CollectionNode::Folder { name: actual, .. }) = doc.nodes.get(folder_id)
                {
                    assert_eq!(
                        actual,
                        if renamed.is_empty() {
                            "未命名收藏夹"
                        } else {
                            renamed
                        }
                    );
                }
            }
            Op::Move { moving, target } => {
                if movable.is_empty() {
                    return;
                }
                let moving_id = &movable[moving % movable.len()];
                let target_id = &folders[target % folders.len()];
                let parent_before = find_parent_id(doc, moving_id);
                let allowed = can_move_into(doc, target_id, moving_id);
                move_node(doc, moving_id, target_id, None);
                let parent_after = find_parent_id(doc, moving_id);
                if allowed {
                    assert_eq!(parent_after.as_deref(), Some(target_id.as_str()));
                } else {
                    assert_eq!(parent_after, parent_before);
                }
            }
            Op::Delete { target } => {
                if movable.is_empty() {
                    return;
                }
                let node_id = &movable[target % movable.len()];
                delete_node(doc, node_id);
                assert!(!doc.nodes.contains_key(node_id));
            }
        }
        assert_tree_invariants(doc);
    }

    #[test]
    fn normalize_settings_clamps_every_field() {
        let settings = normalize_settings(Some(json!({
            "autoMonitor": false,
            "pollInterval": 1,
            "maxHistory": 100_000,
            "collapseLines": 0,
            "theme": "unknown-theme"
        })));
        assert!(!settings.auto_monitor);
        assert_eq!(settings.poll_interval, 200);
        assert_eq!(settings.max_history, 1000);
        assert_eq!(settings.collapse_lines, 1);
        assert_eq!(settings.theme, "calm-blue");
        assert_eq!(
            normalize_settings(Some(json!({"pollInterval": "slow"}))),
            default_settings()
        );
    }

    #[test]
    fn normalize_history_items_honours_zero_limit() {
        let raw = json!([{"type": "text", "content": "x"}]);
        assert!(normalize_history_items(Some(raw), 0).is_empty());
    }

    #[test]
    fn normalize_history_item_handles_files_images_and_text() {
        let files = normalize_history_item(
            &json!({
                "type": "files",
                "files": [
                    {"path": "C:/A.txt"},
                    {"path": "c:/a.txt"},
                    {"path": "D:/b"}
                ]
            }),
            7,
        )
        .expect("文件条目应保留");
        assert_eq!(files.content, "C:/A.txt\nD:/b");
        assert_eq!(files.files.map(|entries| entries.len()), Some(2));

        let image = normalize_history_item(
            &json!({"type": "image", "content": "data:image/png;base64,AAAA", "path": "  img.png "}),
            7,
        )
        .expect("图片条目应保留");
        assert_eq!(image.path.as_deref(), Some("img.png"));

        let text = normalize_history_item(
            &json!({"type": "text", "content": " x ", "path": "ignored.png"}),
            7,
        )
        .expect("文本条目应保留");
        assert_eq!(text.content, "x");
        assert_eq!(text.path, None);
        assert!(normalize_history_item(&json!({"type": "text", "content": "   "}), 7).is_none());
    }

    #[test]
    fn merge_history_items_keeps_latest_per_key() {
        let older = ClipboardHistoryItem {
            item_type: "text".to_string(),
            content: "same".to_string(),
            time: 5,
            path: None,
            files: None,
        };
        let newer = ClipboardHistoryItem {
            item_type: "text".to_string(),
            content: "same".to_string(),
            time: 9,
            path: None,
            files: None,
        };
        let other = ClipboardHistoryItem {
            item_type: "text".to_string(),
            content: "other".to_string(),
            time: 7,
            path: None,
            files: None,
        };
        let merged = merge_history_items(vec![older, newer], vec![other], 10);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].time, 9);
        assert_eq!(merged[1].time, 7);
    }

    #[test]
    fn ensure_collections_sanitizes_malformed_graph() {
        let raw = json!({
            "version": 1,
            "rootId": "root",
            "nodes": {
                "root": {"id": "root", "type": "folder", "name": "收藏夹", "children": ["a", "a", "missing", "a-child"], "createdAt": 1, "updatedAt": 1},
                "a": {"id": "a", "type": "folder", "name": "A", "children": ["b", "a", "root"], "createdAt": 1, "updatedAt": 1},
                "b": {"id": "b", "type": "item", "title": "B", "content": "legacy text", "createdAt": 1, "updatedAt": 1},
                "a-child": {"id": "a-child", "type": "folder", "name": "AChild", "children": [], "createdAt": 1, "updatedAt": 1},
                "orphan": {"id": "orphan", "type": "folder", "name": "Orphan", "children": [], "createdAt": 1, "updatedAt": 1}
            }
        });
        let doc = ensure_collections(Some(raw));
        assert_tree_invariants(&doc);
        assert_eq!(folder_children(&doc, "root"), vec!["a", "a-child"]);
        assert_eq!(folder_children(&doc, "a"), vec!["b"]);
        assert!(!doc.nodes.contains_key("orphan"));
        assert!(matches!(
            doc.nodes.get("b"),
            Some(CollectionNode::Item { content: CollectionItemContent::Text { text }, .. }) if text == "legacy text"
        ));
    }

    #[test]
    fn collection_operations_keep_structure_and_cascade_deletes() {
        let mut doc = ensure_collections(None);
        create_folder(&mut doc, "root", "A");
        let a = find_folder_by_name(&doc, "A").expect("A 收藏夹");
        create_folder(&mut doc, &a, "B");
        let b = find_folder_by_name(&doc, "B").expect("B 收藏夹");
        create_item_with_content(
            &mut doc,
            &b,
            "T",
            CollectionItemContent::Text {
                text: "内容".to_string(),
            },
        );
        assert_tree_invariants(&doc);
        assert!(!can_move_into(&doc, &b, &a), "父收藏夹不能移动到自己的后代");
        move_node(&mut doc, &a, &b, None);
        assert_eq!(find_parent_id(&doc, &a).as_deref(), Some("root"));
        assert!(!can_move_into(&doc, &b, &b));
        delete_node(&mut doc, &a);
        assert_eq!(doc.nodes.len(), 1);
        assert_tree_invariants(&doc);

        update_folder_name(&mut doc, "root", "   ");
        assert_eq!(
            match doc.nodes.get("root") {
                Some(CollectionNode::Folder { name, .. }) => name.as_str(),
                _ => "",
            },
            "未命名收藏夹"
        );
    }

    #[test]
    fn normalize_deleted_map_prunes_old_entries_and_limits_size() {
        let now = now_ms();
        let mut map = serde_json::Map::new();
        for index in 0..900u64 {
            map.insert(format!("k{index}"), Value::from(now - (index % 100)));
        }
        map.insert(
            "old".to_string(),
            Value::from(now.saturating_sub(31 * 24 * 60 * 60 * 1000)),
        );
        let deleted = normalize_deleted_map(Some(Value::Object(map)));
        assert_eq!(deleted.len(), 800);
        assert!(!deleted.contains_key("old"));
        assert!(deleted.values().all(|value| *value > 0));
    }

    #[test]
    fn internal_copy_window_uses_poll_interval_floor() {
        assert!(!within_internal_window(&empty_internal_copy(), 1000));
        let marker = internal_copy("text");
        assert!(within_internal_window(&marker, 200));
        let expired = InternalCopyMarker {
            item_type: "text".to_string(),
            at: now_ms().saturating_sub(5000),
        };
        assert!(!within_internal_window(&expired, 200));
    }

    #[test]
    fn temp_dir_guard_cleans_itself() {
        let path = {
            let dir = TempDir::new("domain");
            let path = dir.path().to_path_buf();
            std::fs::write(path.join("probe.txt"), b"x").expect("写入探针文件");
            path
        };
        assert!(!path.exists());
    }

    proptest! {
        #![proptest_config(prop_config())]

        #[test]
        fn normalize_settings_is_clamped_and_idempotent(raw in arb_json_value()) {
            let settings = normalize_settings(Some(raw));
            prop_assert!((200..=15_000).contains(&settings.poll_interval));
            prop_assert!((10..=1000).contains(&settings.max_history));
            prop_assert!((1..=50).contains(&settings.collapse_lines));
            let again = normalize_settings(Some(serde_json::to_value(&settings).unwrap()));
            prop_assert_eq!(again, settings);
        }

        #[test]
        fn normalize_history_items_respects_limit_and_uniqueness(
            raw in prop::collection::vec(arb_json_value(), 0..30),
            limit in 0usize..40,
        ) {
            let items = normalize_history_items(Some(Value::Array(raw)), limit);
            prop_assert!(items.len() <= limit);
            let mut keys = HashSet::new();
            for item in &items {
                prop_assert!(!item.content.trim().is_empty());
                prop_assert!(item.time > 0);
                prop_assert!(keys.insert(history_uniq_key(item)));
                if item.item_type == "files" {
                    prop_assert!(item.files.as_ref().map(|files| !files.is_empty()).unwrap_or(false));
                }
            }
        }

        #[test]
        fn merge_history_items_sorts_and_keeps_latest(
            primary in prop::collection::vec(arb_history_item(), 0..15),
            secondary in prop::collection::vec(arb_history_item(), 0..15),
            limit in 0usize..20,
        ) {
            let mut latest: HashMap<String, u64> = HashMap::new();
            for item in primary.iter().chain(secondary.iter()) {
                let entry = latest.entry(history_uniq_key(item)).or_insert(item.time);
                *entry = (*entry).max(item.time);
            }
            let merged = merge_history_items(primary, secondary, limit);
            prop_assert!(merged.len() <= limit);
            prop_assert_eq!(merged.len(), latest.len().min(limit));
            for window in merged.windows(2) {
                prop_assert!(window[0].time >= window[1].time);
            }
            let mut keys = HashSet::new();
            for item in &merged {
                let key = history_uniq_key(item);
                prop_assert!(keys.insert(key.clone()));
                prop_assert_eq!(Some(&item.time), latest.get(&key));
            }
        }

        #[test]
        fn ensure_collections_returns_single_root_tree(raw in arb_json_value()) {
            let doc = ensure_collections(Some(raw));
            assert_tree_invariants(&doc);
            let again = ensure_collections(Some(serde_json::to_value(&doc).unwrap()));
            prop_assert_eq!(again, doc);
        }

        #[test]
        fn collection_operation_sequences_preserve_tree(ops in prop::collection::vec(arb_op(), 0..30)) {
            let mut doc = ensure_collections(None);
            for op in &ops {
                apply_op(&mut doc, op);
            }
            assert_tree_invariants(&doc);
        }

        #[test]
        fn normalize_deleted_map_keeps_recent_positive_values(raw in arb_json_value()) {
            let now = now_ms();
            let deleted = normalize_deleted_map(Some(raw));
            prop_assert!(deleted.len() <= 800);
            let cutoff = now.saturating_sub(30 * 24 * 60 * 60 * 1000);
            for value in deleted.values() {
                prop_assert!(*value > 0);
                prop_assert!(*value >= cutoff);
            }
        }

        #[test]
        fn history_uniq_key_depends_on_type_and_content(
            left_type in "[a-z]{0,8}",
            left_content in any::<String>(),
            right_type in "[a-z]{0,8}",
            right_content in any::<String>(),
        ) {
            let left = ClipboardHistoryItem {
                item_type: left_type,
                content: left_content,
                time: 1,
                path: None,
                files: None,
            };
            let right = ClipboardHistoryItem {
                item_type: right_type,
                content: right_content,
                time: 1,
                path: None,
                files: None,
            };
            prop_assert_eq!(
                history_uniq_key(&left) == history_uniq_key(&right),
                left.item_type == right.item_type && left.content == right.content
            );
        }
    }
}
