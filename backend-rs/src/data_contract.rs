use std::path::{Path, PathBuf};

pub const STORAGE_SCHEMA_VERSION: u64 = 1;
pub const DATA_VERSION: u64 = 2;
pub const META_FILE_NAME: &str = "_meta.json";
pub const MIGRATIONS_FILE_NAME: &str = "_migrations.json";
pub const OUTPUT_IMAGES_DIR_NAME: &str = "output-images";
pub const FALLBACK_IMAGES_DIR_NAME: &str = "images";

pub const STORAGE_FILES: [(&str, &str); 5] = [
    ("history", "history.json"),
    ("settings", "settings.json"),
    ("deletedHistory", "deletedHistory.json"),
    ("collections", "collections.json"),
    ("recentFolders", "recentFolders.json"),
];

pub fn output_images_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(OUTPUT_IMAGES_DIR_NAME)
}

pub fn image_data_dirs(root: &Path) -> Vec<PathBuf> {
    vec![
        root.join(OUTPUT_IMAGES_DIR_NAME),
        root.join(FALLBACK_IMAGES_DIR_NAME),
    ]
}

pub fn image_lookup_dirs(root: &Path) -> Vec<PathBuf> {
    vec![
        root.join(OUTPUT_IMAGES_DIR_NAME),
        root.join(FALLBACK_IMAGES_DIR_NAME),
        root.to_path_buf(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::prop_config;
    use proptest::prelude::*;
    use std::collections::BTreeSet;
    use std::path::PathBuf;

    #[test]
    fn storage_files_are_unique_json_files() {
        assert_eq!(STORAGE_FILES.len(), 5);
        let mut keys = BTreeSet::new();
        let mut file_names = BTreeSet::new();
        for (key, file_name) in STORAGE_FILES {
            assert!(keys.insert(key), "存储键必须唯一：{key}");
            assert!(file_names.insert(file_name), "存储文件名必须唯一：{file_name}");
            assert!(file_name.ends_with(".json"), "存储文件必须是 JSON：{file_name}");
        }
        assert_eq!(STORAGE_SCHEMA_VERSION, 1);
        assert_eq!(DATA_VERSION, 2);
    }

    proptest! {
        #![proptest_config(prop_config())]

        #[test]
        fn image_dirs_are_derived_from_root(segments in prop::collection::vec("[A-Za-z0-9_-]{1,12}", 1..4)) {
            let root: PathBuf = segments.iter().map(String::as_str).collect();
            let output = output_images_dir(&root);
            prop_assert_eq!(&output, &root.join(OUTPUT_IMAGES_DIR_NAME));

            let data_dirs = image_data_dirs(&root);
            prop_assert_eq!(data_dirs.len(), 2);
            for dir in &data_dirs {
                prop_assert!(dir.starts_with(&root));
            }

            let lookup_dirs = image_lookup_dirs(&root);
            prop_assert_eq!(lookup_dirs.len(), 3);
            prop_assert!(lookup_dirs.iter().all(|dir| dir.starts_with(&root)));
            prop_assert!(lookup_dirs.contains(&root));
        }
    }
}
