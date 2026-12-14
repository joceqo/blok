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


/// Ce qu'une synchronisation a fait, pour pouvoir le dire.
#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct SyncReport {
    /// Commits recus du distant.
    pub pulled: usize,
    /// Commits envoyes.
    pub pushed: usize,
    /// Vrai quand les deux cotes ont diverge et qu'une fusion a ete faite.
    pub merged: bool,
}

/// Le nom du distant. Un seul, toujours le meme : un coffre se synchronise
/// avec un depot, pas avec une collection.
const REMOTE: &str = "origin";

/// Retient l'adresse du depot distant.
pub(crate) fn set_remote(dir: &Path, url: &str) -> Result<(), String> {
    let repo = open(dir)?;
    // Le jeton ne doit jamais finir dans la config du depot : il irait sur
    // disque en clair, et repartirait dans toute copie du dossier.
    if url.contains('@') && url.starts_with("https://") && url[8..].contains(':') {
        return Err("Put the token in the keychain, not in the url".into());
    }
    match repo.find_remote(REMOTE) {
        Ok(_) => repo.remote_set_url(REMOTE, url).map_err(|e| e.message().to_string()),
        Err(_) => repo.remote(REMOTE, url).map(|_| ()).map_err(|e| e.message().to_string()),
    }
}

/// L'adresse du distant, si elle est posee.
pub(crate) fn remote_url(dir: &Path) -> Result<Option<String>, String> {
    let repo = open(dir)?;
    Ok(repo.find_remote(REMOTE).ok().and_then(|r| r.url().map(|u| u.to_string())))
}

fn credentials(token: Option<String>) -> git2::RemoteCallbacks<'static> {
    let mut callbacks = git2::RemoteCallbacks::new();
    callbacks.credentials(move |_url, username, _allowed| {
        match token {
            // GitHub comme GitLab acceptent le jeton en mot de passe.
            Some(ref secret) => git2::Cred::userpass_plaintext(username.unwrap_or("git"), secret),
            None => git2::Cred::default(),
        }
    });
    callbacks
}

fn head_branch(repo: &git2::Repository) -> Result<String, String> {
    let head = repo.head().map_err(|_| "Nothing committed yet".to_string())?;
    head.shorthand().map(|name| name.to_string()).ok_or_else(|| "Detached head".to_string())
}

/// Va chercher le distant, fusionne ce qui est arrive, renvoie ce qui est parti.
///
/// Le sens compte : on recoit avant d'envoyer. Pousser d'abord sur un depot
/// qui a bouge serait refuse, et forcer ecraserait le travail d'en face.
pub(crate) fn sync(dir: &Path, token: Option<String>) -> Result<SyncReport, String> {
    let repo = open(dir)?;
    let branch = head_branch(&repo)?;
    let mut remote = repo.find_remote(REMOTE).map_err(|_| "No remote set".to_string())?;
    let mut report = SyncReport { pulled: 0, pushed: 0, merged: false };

    let before = repo.head().ok().and_then(|h| h.target());

    {
        let mut options = git2::FetchOptions::new();
        options.remote_callbacks(credentials(token.clone()));
        remote
            .fetch(&[&branch], Some(&mut options), None)
            .map_err(|e| e.message().to_string())?;
    }

    // Ce que le distant a et que nous n'avons pas.
    if let Ok(fetched) = repo.find_reference("FETCH_HEAD") {
        let theirs = repo.reference_to_annotated_commit(&fetched).map_err(|e| e.message().to_string())?;
        let (analysis, _) = repo.merge_analysis(&[&theirs]).map_err(|e| e.message().to_string())?;
        if analysis.is_fast_forward() {
            let mut reference = repo
                .find_reference(&format!("refs/heads/{branch}"))
                .map_err(|e| e.message().to_string())?;
            reference
                .set_target(theirs.id(), "sync: avance sur le distant")
                .map_err(|e| e.message().to_string())?;
            repo.set_head(&format!("refs/heads/{branch}")).map_err(|e| e.message().to_string())?;
            repo.checkout_head(Some(git2::build::CheckoutBuilder::new().force()))
                .map_err(|e| e.message().to_string())?;
        } else if !analysis.is_up_to_date() {
            // Les deux cotes ont ecrit : la fusion est la seule reponse qui ne
            // jette le travail de personne.
            repo.merge(&[&theirs], None, None).map_err(|e| e.message().to_string())?;
            let mut index = repo.index().map_err(|e| e.message().to_string())?;
            if index.has_conflicts() {
                repo.cleanup_state().ok();
                repo.checkout_head(Some(git2::build::CheckoutBuilder::new().force())).ok();
                return Err("Les deux cotes ont change les memes pages".into());
            }
            // Deux parents, pas un : sans le commit distant comme ancetre, le
            // depot d'en face refuserait ce qu'on lui envoie, et avec raison.
            let tree_id = index.write_tree().map_err(|e| e.message().to_string())?;
            let tree = repo.find_tree(tree_id).map_err(|e| e.message().to_string())?;
            let ours = repo.head().map_err(|e| e.message().to_string())?
                .peel_to_commit().map_err(|e| e.message().to_string())?;
            let other = repo.find_commit(theirs.id()).map_err(|e| e.message().to_string())?;
            let who = git2::Signature::now("Blok", "blok@localhost").map_err(|e| e.message().to_string())?;
            repo.commit(Some("HEAD"), &who, &who, "Fusion avec le depot distant", &tree, &[&ours, &other])
                .map_err(|e| e.message().to_string())?;
            repo.cleanup_state().ok();
            repo.checkout_head(Some(git2::build::CheckoutBuilder::new().force()))
                .map_err(|e| e.message().to_string())?;
            report.merged = true;
        }
    }

    let after = repo.head().ok().and_then(|h| h.target());
    if before != after {
        report.pulled = 1;
    }

    {
        let mut options = git2::PushOptions::new();
        options.remote_callbacks(credentials(token));
        let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
        match remote.push(&[&refspec], Some(&mut options)) {
            Ok(()) => report.pushed = 1,
            Err(error) => return Err(error.message().to_string()),
        }
    }

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::{commit, credentials, init, log, remote_url, restore, set_remote, sync};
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


    /// Un depot nu qui sert de distant : une vraie synchronisation, sans reseau.
    fn bare_remote() -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("dossier");
        git2::Repository::init_bare(dir.path()).expect("depot nu");
        dir
    }

    /// Le premier cote pose le depot ; les suivants le clonent, comme une
    /// seconde machine qui rejoint un coffre existant.
    fn first_side(remote: &Path, label: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect(label);
        init(dir.path()).expect("init");
        set_remote(dir.path(), remote.to_str().expect("chemin")).expect("remote");
        dir
    }

    fn joining_side(remote: &Path, label: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect(label);
        let path = dir.path().join("coffre");
        git2::Repository::clone(remote.to_str().expect("chemin"), &path).expect("clone");
        std::mem::forget(std::fs::metadata(&path));
        dir
    }

    #[test]
    fn remembers_where_the_remote_is() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        set_remote(dir.path(), "https://github.test/moi/coffre.git").expect("remote");
        assert_eq!(remote_url(dir.path()).expect("lecture").as_deref(), Some("https://github.test/moi/coffre.git"));
    }

    #[test]
    fn replaces_a_remote_instead_of_adding_a_second() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        set_remote(dir.path(), "https://github.test/a.git").expect("premier");
        set_remote(dir.path(), "https://github.test/b.git").expect("second");
        assert_eq!(remote_url(dir.path()).expect("lecture").as_deref(), Some("https://github.test/b.git"));
    }

    // Un jeton dans l'URL finirait en clair dans .git/config, et repartirait
    // dans toute copie du dossier.
    #[test]
    fn refuses_a_token_hidden_in_the_url() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        assert!(set_remote(dir.path(), "https://moi:ghp_secret@github.test/a.git").is_err());
    }

    #[test]
    fn sends_what_this_side_wrote() {
        let remote = bare_remote();
        let mine = first_side(remote.path(), "mien");
        write(mine.path(), "page.json", "{}");
        commit(mine.path(), "une page").expect("commit");
        let report = sync(mine.path(), None).expect("sync");
        assert_eq!(report.pushed, 1);
    }

    // Ce qu'une autre machine a ecrit doit arriver ici.
    #[test]
    fn brings_back_what_the_other_side_wrote() {
        let remote = bare_remote();
        let theirs = first_side(remote.path(), "leur");
        write(theirs.path(), "page.json", "de la-bas");
        commit(theirs.path(), "leur page").expect("commit");
        sync(theirs.path(), None).expect("sync eux");

        let holder = joining_side(remote.path(), "mien");
        let mine = holder.path().join("coffre");
        write(&mine, "autre.json", "d ici");
        commit(&mine, "ma page").expect("commit");
        sync(&mine, None).expect("sync moi");

        assert!(mine.join("page.json").exists(), "la page d en face doit arriver");
        assert!(mine.join("autre.json").exists(), "la mienne doit rester");
    }

    // Deux cotes qui ecrivent des pages differentes doivent fusionner, pas
    // s'ecraser : aucun des deux travaux ne se perd.
    #[test]
    fn merges_two_sides_that_both_wrote() {
        let remote = bare_remote();
        let theirs = first_side(remote.path(), "leur");
        write(theirs.path(), "commune.json", "base");
        commit(theirs.path(), "base").expect("commit");
        sync(theirs.path(), None).expect("sync");

        let holder = joining_side(remote.path(), "mien");
        let mine = holder.path().join("coffre");

        write(theirs.path(), "leur.json", "leur travail");
        commit(theirs.path(), "leur ajout").expect("commit");
        sync(theirs.path(), None).expect("sync eux");

        write(&mine, "mien.json", "mon travail");
        commit(&mine, "mon ajout").expect("commit");
        let report = sync(&mine, None).expect("sync moi");

        assert!(report.merged, "une divergence doit fusionner");
        assert!(mine.join("leur.json").exists(), "leur travail doit arriver");
        assert!(mine.join("mien.json").exists(), "le mien doit rester");
    }

    // La meme page changee des deux cotes ne peut pas etre tranchee toute
    // seule : mieux vaut le dire que choisir a l'aveugle.
    #[test]
    fn says_so_when_both_sides_changed_the_same_page() {
        let remote = bare_remote();
        let theirs = first_side(remote.path(), "leur");
        write(theirs.path(), "commune.json", "base");
        commit(theirs.path(), "base").expect("commit");
        sync(theirs.path(), None).expect("sync");

        let holder = joining_side(remote.path(), "mien");
        let mine = holder.path().join("coffre");

        write(theirs.path(), "commune.json", "version de la-bas");
        commit(theirs.path(), "leur version").expect("commit");
        sync(theirs.path(), None).expect("sync eux");

        write(&mine, "commune.json", "version d ici");
        commit(&mine, "ma version").expect("commit");
        let refused = sync(&mine, None).expect_err("un conflit doit etre annonce");
        assert!(refused.contains("memes pages"), "le message doit dire ce qui s est passe : {refused}");

        // Et le coffre doit rester utilisable : un depot laisse en pleine
        // fusion refuserait tout, jusqu a une ligne de commande.
        let repo = git2::Repository::open(&mine).expect("depot");
        assert_eq!(repo.state(), git2::RepositoryState::Clean, "le depot ne doit pas rester en fusion");
        write(&mine, "apres.json", "on continue");
        assert!(commit(&mine, "apres le conflit").expect("commit").is_some(), "on doit pouvoir continuer a ecrire");
    }

    #[test]
    fn refuses_to_sync_without_a_remote() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        write(dir.path(), "page.json", "{}");
        commit(dir.path(), "une").expect("commit");
        assert!(sync(dir.path(), None).is_err());
    }

    #[test]
    fn says_nothing_to_send_before_the_first_commit() {
        let remote = bare_remote();
        let mine = first_side(remote.path(), "mien");
        assert!(sync(mine.path(), None).is_err(), "sans commit, il n y a pas de branche");
    }

    /// L'epreuve du feu : un vrai depot distant.
    ///
    /// Ignore par defaut — il demande un reseau et un jeton. Pour le lancer :
    /// `BLOK_VAULT_URL=https://github.com/moi/coffre.git BLOK_VAULT_TOKEN=... \
    ///  cargo test --lib vault::tests::talks_to_a_real_remote -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn talks_to_a_real_remote() {
        let Ok(url) = std::env::var("BLOK_VAULT_URL") else { return };
        let token = std::env::var("BLOK_VAULT_TOKEN").ok();

        let fresh = |to: &Path| {
            let mut options = git2::FetchOptions::new();
            options.remote_callbacks(credentials(token.clone()));
            let mut builder = git2::build::RepoBuilder::new();
            builder.fetch_options(options);
            builder.clone(&url, to)
        };

        // Comme une seconde machine qui rejoint un coffre : on clone, on
        // ecrit, on renvoie. Un depot neuf divergerait des le premier mot.
        let holder = tempfile::tempdir().expect("dossier");
        let dir = holder.path().join("coffre");
        if fresh(&dir).is_err() {
            // Le distant est vide : c'est cette machine qui le pose.
            std::fs::create_dir_all(&dir).expect("dossier");
            init(&dir).expect("init");
        }
        set_remote(&dir, &url).expect("remote");
        let dir = dir.as_path();
        let stamp = std::env::var("BLOK_VAULT_STAMP").unwrap_or_else(|_| "essai".into());
        write(dir, "page.json", &format!("{{\"essai\":\"{stamp}\"}}"));
        commit(dir, "Une page ecrite par le coffre").expect("commit");
        let report = sync(dir, token.clone()).expect("sync");
        println!("[REEL] envoye: {} recu: {} fusion: {}", report.pushed, report.pulled, report.merged);
        assert_eq!(report.pushed, 1);

        // Et ce qui est parti doit revenir : un second coffre, vide, le relit.
        let other = tempfile::tempdir().expect("dossier");
        let path = other.path().join("relecture");
        fresh(&path).expect("clone");
        let read = std::fs::read_to_string(path.join("page.json")).expect("relecture");
        println!("[REEL] relu depuis le distant: {read}");
        assert!(read.contains(&stamp), "la page doit revenir telle qu elle est partie");
    }

    /// Deux machines, un coffre, le vrai GitHub. Ignore comme son voisin.
    #[test]
    #[ignore]
    fn two_machines_keep_each_other_s_work() {
        let Ok(url) = std::env::var("BLOK_VAULT_URL") else { return };
        let token = std::env::var("BLOK_VAULT_TOKEN").ok();
        let stamp = std::env::var("BLOK_VAULT_STAMP").unwrap_or_else(|_| "duo".into());

        let join = |to: &Path| {
            let mut options = git2::FetchOptions::new();
            options.remote_callbacks(credentials(token.clone()));
            let mut builder = git2::build::RepoBuilder::new();
            builder.fetch_options(options);
            builder.clone(&url, to).expect("clone");
            set_remote(to, &url).expect("remote");
        };

        let first = tempfile::tempdir().expect("dossier");
        let a = first.path().join("a");
        join(&a);
        let second = tempfile::tempdir().expect("dossier");
        let b = second.path().join("b");
        join(&b);

        // Chacune ecrit sa page, sans savoir ce que fait l'autre.
        write(&a, &format!("de-a-{stamp}.json"), "ecrit par la machine A");
        commit(&a, "A ecrit").expect("commit A");
        sync(&a, token.clone()).expect("sync A");

        write(&b, &format!("de-b-{stamp}.json"), "ecrit par la machine B");
        commit(&b, "B ecrit").expect("commit B");
        let report = sync(&b, token.clone()).expect("sync B");
        println!("[DUO] B -> envoye: {} recu: {} fusion: {}", report.pushed, report.pulled, report.merged);

        assert!(report.merged, "B doit avoir fusionne le travail de A");
        assert!(b.join(format!("de-a-{stamp}.json")).exists(), "le travail de A doit etre arrive chez B");
        assert!(b.join(format!("de-b-{stamp}.json")).exists(), "celui de B doit rester");

        // Et A, en se synchronisant a son tour, doit recevoir celui de B.
        let back = sync(&a, token).expect("sync A de nouveau");
        println!("[DUO] A -> envoye: {} recu: {} fusion: {}", back.pushed, back.pulled, back.merged);
        assert!(a.join(format!("de-b-{stamp}.json")).exists(), "le travail de B doit revenir chez A");
    }

    /// Une base dont chaque ligne a sa ligne de fichier : deux machines qui
    /// editent des lignes differentes doivent fusionner toutes seules.
    #[test]
    fn two_machines_edit_different_rows_of_one_database() {
        let remote = bare_remote();
        let theirs = first_side(remote.path(), "leur");

        // Vingt lignes, une par ligne de fichier, comme le format les ecrit.
        let base: Vec<String> = (0..20)
            .map(|i| format!("```blok\n{{\"id\":\"row-{i}\",\"type\":\"database-row\",\"data\":{{\"c\":\"valeur {i}\"}}}}\n```"))
            .collect();
        write(theirs.path(), "base.md", &base.join("\n\n"));
        commit(theirs.path(), "la base").expect("commit");
        sync(theirs.path(), None).expect("sync");

        let holder = joining_side(remote.path(), "mien");
        let mine = holder.path().join("coffre");

        // Eux changent la ligne 3, moi la ligne 17.
        let mut leur = base.clone();
        leur[3] = leur[3].replace("valeur 3", "change par eux");
        write(theirs.path(), "base.md", &leur.join("\n\n"));
        commit(theirs.path(), "leur ligne").expect("commit");
        sync(theirs.path(), None).expect("sync eux");

        let mut mien = base.clone();
        mien[17] = mien[17].replace("valeur 17", "change par moi");
        write(&mine, "base.md", &mien.join("\n\n"));
        commit(&mine, "ma ligne").expect("commit");
        let report = sync(&mine, None).expect("deux lignes differentes doivent fusionner");

        assert!(report.merged, "la fusion doit se faire toute seule");
        let merged = std::fs::read_to_string(mine.join("base.md")).expect("relecture");
        assert!(merged.contains("change par eux"), "leur ligne doit etre la");
        assert!(merged.contains("change par moi"), "la mienne aussi");
        assert!(merged.contains("valeur 10"), "le reste de la base ne doit pas bouger");
    }

    #[test]
    fn refuses_a_commit_id_it_cannot_read() {
        let dir = tempfile::tempdir().expect("dossier");
        init(dir.path()).expect("init");
        assert!(restore(dir.path(), "pas un identifiant").is_err());
    }
}
