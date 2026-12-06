//! L'historique d'un espace local, dans un vrai depot git.
//!
//! Le dossier de l'espace est le depot : ses pages, son index et ses images y
//! sont deja, et git se pose par-dessus sans rien deplacer. Tolaria fait de
//! meme — « every vault is a git repository » — ce qui donne un historique
//! complet, n'importe quel remote, et aucune dependance a un serveur.
//!
//! Rien n'est commite quand rien n'a change : un depot dont chaque ouverture
//! ajoute un commit vide devient illisible en une semaine.

use std::path::Path;

/// Ce qu'une ligne d'historique montre a quelqu'un.
#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct VaultCommit {
    pub id: String,
    pub message: String,
    /// Secondes depuis l'epoque, telles que git les garde.
    pub at: i64,
}

fn open(dir: &Path) -> Result<git2::Repository, String> {
    git2::Repository::open(dir).map_err(|error| error.message().to_string())
}

/// Pose un depot sur un dossier qui n'en a pas.
///
/// Idempotent : un espace deja versionne garde son historique. Le rouvrir
/// efface sinon tout ce que la personne avait accumule.
pub(crate) fn init(dir: &Path) -> Result<bool, String> {
    if git2::Repository::open(dir).is_ok() {
        return Ok(false);
    }
    std::fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    git2::Repository::init(dir).map_err(|error| error.message().to_string())?;
    Ok(true)
}

/// Enregistre l'etat du dossier, ou rend `None` s'il n'a pas bouge.
pub(crate) fn commit(dir: &Path, message: &str) -> Result<Option<String>, String> {
    let repo = open(dir)?;
    let mut index = repo.index().map_err(|e| e.message().to_string())?;
    index
        .add_all(["*"], git2::IndexAddOption::DEFAULT, None)
        .map_err(|e| e.message().to_string())?;
    index.write().map_err(|e| e.message().to_string())?;

    let tree_id = index.write_tree().map_err(|e| e.message().to_string())?;
    let tree = repo.find_tree(tree_id).map_err(|e| e.message().to_string())?;

    let parent = repo.head().ok().and_then(|head| head.peel_to_commit().ok());
    // Un arbre identique a celui du parent : rien n'a change, donc rien a dire.
    if let Some(ref previous) = parent {
        if previous.tree_id() == tree_id {
            return Ok(None);
        }
    }

    let who = git2::Signature::now("Blok", "blok@localhost").map_err(|e| e.message().to_string())?;
    let parents: Vec<&git2::Commit> = parent.iter().collect();
    let id = repo
        .commit(Some("HEAD"), &who, &who, message, &tree, &parents)
        .map_err(|e| e.message().to_string())?;
    Ok(Some(id.to_string()))
}

/// L'historique, le plus recent en tete.
pub(crate) fn log(dir: &Path, limit: usize) -> Result<Vec<VaultCommit>, String> {
    let repo = open(dir)?;
    // Un depot sans commit n'a pas de HEAD : un historique vide, pas une erreur.
    if repo.head().is_err() {
        return Ok(Vec::new());
    }
    let mut walk = repo.revwalk().map_err(|e| e.message().to_string())?;
    walk.push_head().map_err(|e| e.message().to_string())?;
    let mut out = Vec::new();
    for id in walk.take(limit) {
        let id = id.map_err(|e| e.message().to_string())?;
        let commit = repo.find_commit(id).map_err(|e| e.message().to_string())?;
        out.push(VaultCommit {
            id: id.to_string(),
            message: commit.message().unwrap_or("").to_string(),
            at: commit.time().seconds(),
        });
    }
    Ok(out)
}

/// Remet le dossier dans l'etat d'un commit, sans effacer ce qui a suivi.
///
/// L'historique est garde entier : on revient a un etat, on ne reecrit pas le
/// passe. Ce qui n'etait pas enregistre est perdu, alors le travail en cours
/// est commite d'abord.
pub(crate) fn restore(dir: &Path, id: &str) -> Result<(), String> {
    let repo = open(dir)?;
    let oid = git2::Oid::from_str(id).map_err(|_| "Invalid commit id".to_string())?;
    let commit = repo.find_commit(oid).map_err(|e| e.message().to_string())?;
    let tree = commit.tree().map_err(|e| e.message().to_string())?;
    commit_pending(dir)?;
    repo.checkout_tree(
        tree.as_object(),
        Some(git2::build::CheckoutBuilder::new().force().remove_untracked(true)),
    )
    .map_err(|e| e.message().to_string())?;
    Ok(())
}

fn commit_pending(dir: &Path) -> Result<(), String> {
    commit(dir, "Travail en cours, avant un retour en arriere")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{commit, init, log, restore};
    use std::path::Path;

    fn write(dir: &Path, name: &str, body: &str) {
        std::fs::write(dir.join(name), body).expect("ecriture");
    }

    #[test]
    fn lays_a_repository_over_a_folder_that_has_none() {
        let dir = tempfile::tempdir().expect("dossier");
        assert!(init(dir.path()).expect("init"));
        assert!(dir.path().join(".git").exists());
    }

    // Rouvrir un espace ne doit pas effacer ce qu'il avait accumule.
    #[test]
    fn leaves_an_existing_history_alone() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        write(dir.path(), "page.json", "{}");
        let first = commit(dir.path(), "premiere").expect("commit");
        assert!(init(dir.path()).expect("re-init") == false);
        assert_eq!(log(dir.path(), 10).expect("log").len(), 1);
        assert!(first.is_some());
    }

    #[test]
    fn records_what_the_folder_holds() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        write(dir.path(), "page.json", "{\"title\":\"A\"}");
        assert!(commit(dir.path(), "une page").expect("commit").is_some());
        let history = log(dir.path(), 10).expect("log");
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].message, "une page");
    }

    // Un depot qui gagne un commit vide a chaque ouverture devient illisible.
    #[test]
    fn says_nothing_when_nothing_changed() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        write(dir.path(), "page.json", "{}");
        commit(dir.path(), "premiere").expect("commit");
        assert_eq!(commit(dir.path(), "rien de neuf").expect("commit"), None);
        assert_eq!(log(dir.path(), 10).expect("log").len(), 1);
    }

    #[test]
    fn records_a_change_that_follows() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        write(dir.path(), "page.json", "{}");
        commit(dir.path(), "premiere").expect("commit");
        write(dir.path(), "page.json", "{\"title\":\"change\"}");
        assert!(commit(dir.path(), "seconde").expect("commit").is_some());
        assert_eq!(log(dir.path(), 10).expect("log").len(), 2);
    }

    // Les images comptent autant que les pages : un historique qui les oublie
    // rendrait une page restauree sans ses illustrations.
    #[test]
    fn records_the_pictures_too() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        std::fs::create_dir_all(dir.path().join("assets")).expect("dossier assets");
        write(dir.path(), "assets/a.png", "des octets");
        commit(dir.path(), "une image").expect("commit");
        restore_and_check(dir.path());
    }

    fn restore_and_check(dir: &Path) {
        let first = log(dir, 10).expect("log")[0].id.clone();
        std::fs::remove_file(dir.join("assets/a.png")).expect("suppression");
        restore(dir, &first).expect("restore");
        assert!(dir.join("assets/a.png").exists(), "l'image doit revenir");
    }

    #[test]
    fn the_newest_commit_comes_first() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        write(dir.path(), "page.json", "1");
        commit(dir.path(), "une").expect("commit");
        write(dir.path(), "page.json", "2");
        commit(dir.path(), "deux").expect("commit");
        let history = log(dir.path(), 10).expect("log");
        assert_eq!(history[0].message, "deux");
        assert_eq!(history[1].message, "une");
    }

    #[test]
    fn an_empty_repository_has_an_empty_history() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        assert_eq!(log(dir.path(), 10).expect("log").len(), 0);
    }

    // Revenir en arriere ne doit pas faire perdre ce qui n'etait pas enregistre.
    #[test]
    fn keeps_unsaved_work_before_going_back() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        write(dir.path(), "page.json", "premiere version");
        let first = commit(dir.path(), "une").expect("commit").expect("id");
        write(dir.path(), "page.json", "travail en cours");
        restore(dir.path(), &first).expect("restore");
        assert_eq!(std::fs::read_to_string(dir.path().join("page.json")).expect("relecture"), "premiere version");
        // Le travail en cours est dans l'historique, pas perdu.
        assert!(log(dir.path(), 10).expect("log").len() >= 2);
    }

    #[test]
    fn refuses_a_commit_id_it_cannot_read() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        assert!(restore(dir.path(), "pas un identifiant").is_err());
    }
}
