use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClipboardHistoryItem {
    #[serde(rename = "type")]
    pub item_type: String,
    pub content: String,
    pub time: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<ClipboardFileEntry>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFileEntry {
    pub path: String,
    pub name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extension: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified_at: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardHistorySettings {
    pub auto_monitor: bool,
    pub poll_interval: u64,
    pub max_history: usize,
    pub collapse_lines: u64,
    pub theme: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum CollectionNode {
    #[serde(rename = "folder", rename_all = "camelCase")]
    Folder {
        id: String,
        name: String,
        children: Vec<String>,
        created_at: u64,
        updated_at: u64,
    },
    #[serde(rename = "item", rename_all = "camelCase")]
    Item {
        id: String,
        title: String,
        content: CollectionItemContent,
        created_at: u64,
        updated_at: u64,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum CollectionItemContent {
    #[serde(rename = "text", rename_all = "camelCase")]
    Text { text: String },
    #[serde(rename = "image", rename_all = "camelCase")]
    Image {
        reference: String,
        path: String,
        mime: String,
        width: u32,
        height: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        source_name: Option<String>,
    },
    #[serde(rename = "mixed", rename_all = "camelCase")]
    Mixed {
        text: String,
        image: CollectionImagePart,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionImagePart {
    #[serde(rename = "type")]
    pub content_type: String,
    pub reference: String,
    pub path: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_name: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionsDoc {
    pub version: u64,
    pub root_id: String,
    pub nodes: BTreeMap<String, CollectionNode>,
}

pub type DeletedHistoryMap = BTreeMap<String, u64>;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardHistorySnapshot {
    pub history: Vec<ClipboardHistoryItem>,
    pub settings: ClipboardHistorySettings,
    pub deleted: DeletedHistoryMap,
    pub collections: CollectionsDoc,
    pub recent_folders: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanImageEntry {
    pub file_name: String,
    pub path: String,
    pub size_bytes: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanImageReport {
    pub scanned_files: usize,
    pub referenced_files: usize,
    pub orphan_count: usize,
    pub orphan_bytes: u64,
    pub orphans: Vec<OrphanImageEntry>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanImageDeleteFailure {
    pub path: String,
    pub error: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanImageCleanupReport {
    pub detected: OrphanImageReport,
    pub deleted_count: usize,
    pub deleted_bytes: u64,
    pub failed: Vec<OrphanImageDeleteFailure>,
    pub remaining: OrphanImageReport,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardImageDraft {
    pub data_url: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug)]
pub struct InternalCopyMarker {
    pub item_type: String,
    pub at: u64,
}

#[derive(Debug, Deserialize)]
pub struct RequestFrame {
    pub id: Option<String>,
    #[serde(rename = "type")]
    pub frame_type: Option<String>,
    pub method: Option<String>,
    #[serde(default)]
    pub params: serde_json::Value,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{arb_history_item, arb_item_content, arb_settings, prop_config};
    use proptest::prelude::*;
    use serde_json::json;
    use std::collections::BTreeMap;

    fn arb_node() -> impl Strategy<Value = CollectionNode> {
        prop_oneof![
            (
                any::<String>(),
                prop::collection::vec(any::<String>(), 0..4),
                1u64..1000,
                1u64..1000,
            )
                .prop_map(|(name, children, created_at, updated_at)| {
                    CollectionNode::Folder {
                        id: String::new(),
                        name,
                        children,
                        created_at,
                        updated_at,
                    }
                }),
            (any::<String>(), arb_item_content(), 1u64..1000, 1u64..1000).prop_map(
                |(title, content, created_at, updated_at)| CollectionNode::Item {
                    id: String::new(),
                    title,
                    content,
                    created_at,
                    updated_at,
                }
            ),
        ]
    }

    fn arb_doc() -> impl Strategy<Value = CollectionsDoc> {
        prop::collection::vec((".{0,12}", arb_node()), 0..5).prop_map(|pairs| {
            let mut nodes = BTreeMap::new();
            nodes.insert(
                "root".to_string(),
                CollectionNode::Folder {
                    id: "root".to_string(),
                    name: "收藏夹".to_string(),
                    children: Vec::new(),
                    created_at: 1,
                    updated_at: 1,
                },
            );
            for (id, node) in pairs {
                let node = match node {
                    CollectionNode::Folder {
                        name,
                        children,
                        created_at,
                        updated_at,
                        ..
                    } => CollectionNode::Folder {
                        id: id.clone(),
                        name,
                        children,
                        created_at,
                        updated_at,
                    },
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
                nodes.insert(id, node);
            }
            CollectionsDoc {
                version: 2,
                root_id: "root".to_string(),
                nodes,
            }
        })
    }

    #[test]
    fn history_item_uses_contract_field_names() {
        let item = ClipboardHistoryItem {
            item_type: "text".to_string(),
            content: "hello".to_string(),
            time: 42,
            path: Some("clipboard-image-abcdef12.png".to_string()),
            files: None,
        };
        let value = serde_json::to_value(&item).expect("序列化历史条目");
        assert_eq!(value["type"], "text");
        assert_eq!(value["content"], "hello");
        assert_eq!(value["time"], 42);
        assert_eq!(value["path"], "clipboard-image-abcdef12.png");
        assert!(value.get("files").is_none());
    }

    #[test]
    fn settings_and_collections_use_camel_case_contract() {
        let settings = ClipboardHistorySettings {
            auto_monitor: false,
            poll_interval: 1500,
            max_history: 80,
            collapse_lines: 9,
            theme: "nord-night".to_string(),
        };
        let value = serde_json::to_value(&settings).expect("序列化设置");
        assert_eq!(value["autoMonitor"], false);
        assert_eq!(value["pollInterval"], 1500);
        assert_eq!(value["maxHistory"], 80);
        assert_eq!(value["collapseLines"], 9);

        let folder = CollectionNode::Folder {
            id: "f".to_string(),
            name: "F".to_string(),
            children: vec!["i".to_string()],
            created_at: 1,
            updated_at: 2,
        };
        let folder_value = serde_json::to_value(&folder).expect("序列化收藏夹");
        assert_eq!(folder_value["type"], "folder");
        assert_eq!(folder_value["createdAt"], 1);
        assert_eq!(folder_value["updatedAt"], 2);

        let item = CollectionNode::Item {
            id: "i".to_string(),
            title: "T".to_string(),
            content: CollectionItemContent::Image {
                reference: "img:abcdef12".to_string(),
                path: "/images/clipboard-image-abcdef12.png".to_string(),
                mime: "image/png".to_string(),
                width: 3,
                height: 2,
                source_name: Some("source.png".to_string()),
            },
            created_at: 3,
            updated_at: 4,
        };
        let item_value = serde_json::to_value(&item).expect("序列化收藏条目");
        assert_eq!(item_value["type"], "item");
        assert_eq!(item_value["content"]["type"], "image");
        assert_eq!(item_value["content"]["sourceName"], "source.png");
    }

    proptest! {
        #![proptest_config(prop_config())]

        #[test]
        fn history_item_serde_roundtrip(item in arb_history_item()) {
            let value = serde_json::to_value(&item).expect("序列化历史条目");
            let back: ClipboardHistoryItem = serde_json::from_value(value).expect("反序列化历史条目");
            prop_assert_eq!(back, item);
        }

        #[test]
        fn settings_serde_roundtrip(settings in arb_settings()) {
            let value = serde_json::to_value(&settings).expect("序列化设置");
            let back: ClipboardHistorySettings = serde_json::from_value(value).expect("反序列化设置");
            prop_assert_eq!(back, settings);
        }

        #[test]
        fn collections_doc_serde_roundtrip(doc in arb_doc()) {
            let value = serde_json::to_value(&doc).expect("序列化收藏文档");
            let back: CollectionsDoc = serde_json::from_value(value).expect("反序列化收藏文档");
            prop_assert_eq!(back, doc);
        }
    }

    #[test]
    fn unknown_fields_are_ignored_when_deserializing() {
        let value = json!({
            "type": "text",
            "content": "x",
            "time": 1,
            "extra": {"deep": true}
        });
        let item: ClipboardHistoryItem = serde_json::from_value(value).expect("未知字段不应导致失败");
        assert_eq!(item.content, "x");
    }
}
