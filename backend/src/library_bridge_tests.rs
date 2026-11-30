use crate::library_bridge::*;
use rusqlite::Connection;
use std::fs;

#[test]
fn reads_stored_and_linked_attachments_from_live_wal_and_watches_original_files() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Zotero");
    let watched = tmp.path().join("Papers");
    fs::create_dir_all(root.join("storage/KEY")).unwrap();
    fs::create_dir_all(watched.join(".hidden")).unwrap();
    let linked = watched.join("linked.pdf");
    let stored = root.join("storage/KEY/article.pdf");
    for path in [&linked, &stored, &watched.join(".hidden/skip.pdf")] {
        fs::write(path, b"%PDF-fixture").unwrap()
    }
    let path = root.join("zotero.sqlite");
    let db = Connection::open(&path).unwrap();
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
        CREATE TABLE items(itemID INTEGER,key TEXT); CREATE TABLE itemAttachments(itemID,parentItemID,path);
        CREATE TABLE fields(fieldID,fieldName); CREATE TABLE itemData(itemID,fieldID,valueID);
        CREATE TABLE itemDataValues(valueID,value); CREATE TABLE creators(creatorID,firstName,lastName);
        CREATE TABLE itemCreators(itemID,creatorID,orderIndex);
        INSERT INTO items VALUES(1,'PARENT'),(2,'KEY'),(3,'LINK');
        INSERT INTO itemAttachments VALUES(2,1,'storage:article.pdf');
        INSERT INTO fields VALUES(1,'title'),(2,'DOI'),(3,'date');
        INSERT INTO itemDataValues VALUES(1,'A title'),(2,'10.1234/example'),(3,'2020-04-12');
        INSERT INTO itemData VALUES(1,1,1),(1,2,2),(1,3,3);
        INSERT INTO creators VALUES(1,'Ada','Lovelace'),(2,'Grace','Hopper');
        INSERT INTO itemCreators VALUES(1,2,1),(1,1,0);").unwrap();
    db.execute(
        "INSERT INTO itemAttachments VALUES(3,1,?)",
        [linked.to_str().unwrap()],
    )
    .unwrap();
    let stamp = || {
        ["zotero.sqlite", "zotero.sqlite-wal", "zotero.sqlite-shm"].map(|n| {
            let p = root.join(n);
            (
                fs::metadata(&p).unwrap().modified().unwrap(),
                fs::read(p).unwrap(),
            )
        })
    };
    let before = stamp();
    let config = Config {
        zotero_directory: Some(root.clone()),
        watched_folders: vec![watched.clone()],
    };
    let files = scan(&config, true).unwrap();
    assert_eq!(files.len(), 2);
    for file in files {
        assert!(file.path == stored || file.path == linked);
        assert_eq!(file.title, "A title");
        assert_eq!(file.authors, ["Ada Lovelace", "Grace Hopper"]);
        assert_eq!(file.year.as_deref(), Some("2020"));
        assert_eq!(file.doi.as_deref(), Some("10.1234/example"));
    }
    assert_eq!(before, stamp());
    assert_eq!(fs::read_dir(root.join("storage/KEY")).unwrap().count(), 1);
    fs::write(watched.join("new.PDF"), b"%PDF-new").unwrap();
    assert_eq!(scan(&config, false).unwrap().len(), 2);
    assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 2);
}
