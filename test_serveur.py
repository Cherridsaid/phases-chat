"""Vérifie le pont local sur un port réservé au test, sans compte ni moteur Codex réel."""
import asyncio
import io
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import uvicorn
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

with tempfile.TemporaryDirectory() as profil_test, patch.dict(os.environ, LOCALAPPDATA=profil_test):
    import serveur


@contextmanager
def pont_test(sans_moteur=True):
    with socket.socket() as prise, tempfile.TemporaryDirectory() as temp:
        prise.bind(("127.0.0.1", 0))
        port = prise.getsockname()[1]
        base = f"http://127.0.0.1:{port}"
        service = uvicorn.Server(uvicorn.Config(serveur.app, log_level="warning"))
        with (patch.multiple(serveur, PORT=port, PORT_PREVU=port, SANS_MOTEUR=sans_moteur,
                             COFFRE=None, DOSSIER_IMAGES=Path(temp) / "images",
                             FICHIER_PID=Path(temp) / "phases-chat.pid",
                             FICHIER_PANNES=Path(temp) / "pannes.jsonl",
                             FICHIER_REGLAGES_PAGE=Path(temp) / "reglages-page.json"),
              patch.object(sys, "argv", [__file__, "--sans-navigateur"])):
            thread = threading.Thread(target=service.run, kwargs={"sockets": [prise]}, daemon=True)
            thread.start()
            try:
                for _ in range(100):
                    if service.started or not thread.is_alive():
                        break
                    time.sleep(0.05)
                assert service.started, "le pont de test doit démarrer"
                yield base
            finally:
                service.should_exit = True
                thread.join(timeout=5)
                assert not thread.is_alive(), "le pont de test doit s'arrêter"


def requete(base, chemin, entetes=None, corps=None):
    req = urllib.request.Request(base + chemin, data=corps, headers=entetes or {})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def ws_ferme(url, origine, premier):
    """True si le pont refuse la connexion (ou la coupe apres le premier message)."""
    try:
        with connect(url, origin=origine, open_timeout=5) as ws:
            ws.send(json.dumps(premier))
            ws.recv(timeout=5)
            return False
    except (ConnectionClosed, InvalidStatus):
        return True


def verifier_mise_a_jour(http, entetes):
    installee, derniere = "1.0.0", "1.1.0"
    maintenant = datetime.now(timezone.utc)
    publiee = maintenant
    installations = []
    echec_installation = False
    installation_en_cours = threading.Event()
    terminer_installation = threading.Event()

    def commande(*args, attente=60):
        nonlocal installee
        if args == ("codex", "--version"):
            return "codex-cli " + installee
        if args == ("npm", "view", "@openai/codex", "dist-tags.latest", "--json"):
            return json.dumps(derniere)
        if args == ("npm", "view", "@openai/codex", "time", "--json"):
            return json.dumps({derniere: publiee.isoformat()} if publiee else {})
        assert args == ("npm", "install", "-g", "@openai/codex@" + derniere), args
        installations.append(derniere)
        if echec_installation:
            raise subprocess.CalledProcessError(1, args)
        installation_en_cours.set()
        assert terminer_installation.wait(5), "la mise à jour de test doit pouvoir finir"
        installee = derniere
        return ""

    with (patch.dict(os.environ, PHASES_CHAT_DELAI_MAJ_HEURES="72"),
          patch.object(serveur, "_commande", side_effect=commande),
          patch.object(serveur, "methode_maj", return_value="npm"),
          patch.object(serveur, "SANS_MOTEUR", False),
          patch.object(serveur.moteur, "arreter") as arreter,
          patch.object(serveur, "demarrer_moteur", new_callable=AsyncMock) as demarrer):
        code, donnees = http("/api/version", entetes)
        infos = json.loads(donnees)
        assert code == 200 and infos["installee"] == installee and infos["derniere"] == derniere
        assert 71 <= infos["attente_heures"] <= 72
        assert http("/api/maj", entetes, b"")[0] == 409, "délai en cours"
        publiee = None
        assert http("/api/maj", entetes, b"")[0] == 503, "date requise mais inconnue"
        arreter.assert_not_called()
        assert not installations

        publiee = maintenant - timedelta(days=4)
        with patch.object(serveur.moteur, "tours", {"tour-de-test"}):
            assert http("/api/maj", entetes, b"")[0] == 409, "tour en cours"
        arreter.assert_not_called()
        echec_installation = True
        assert http("/api/maj", entetes, b"")[0] == 502, "échec npm signalé"
        demarrer.assert_awaited_once()
        echec_installation = False
        with ThreadPoolExecutor(max_workers=1) as appels:
            progression = appels.submit(http, "/api/maj", entetes, b"")
            try:
                assert installation_en_cours.wait(5)
                assert http("/api/maj", entetes, b"")[0] == 409, "double clic sur la mise à jour"
            finally:
                terminer_installation.set()
            code, donnees = progression.result(timeout=5)
        assert code == 200 and json.loads(donnees)["installee"] == derniere
        assert installations == [derniere, derniere] and arreter.call_count == demarrer.await_count == 2
        assert http("/api/maj", entetes, b"")[0] == 409, "version déjà installée"
        assert len(installations) == 2


def verifier_relance(http):
    with tempfile.TemporaryDirectory() as autre:
        marqueur = Path(autre) / "phases-chat.pid"
        with (patch.object(serveur, "FICHIER_PID", marqueur),
              patch.object(subprocess, "run") as processus):
            assert serveur.relancer_instance() is None, "le port seul ne désigne pas cette copie"
            marqueur.write_text("4294967296", encoding="utf-8")
            assert serveur.relancer_instance() is None, "un ancien PID seul ne prouve rien"
            processus.assert_not_called()
        with patch.object(serveur, "RACINE", Path(autre)):
            cle_copie = serveur.cle_instance(serveur.INSTANCE)
        assert http("/api/instance/relancer", {"X-Instance": cle_copie}, b"")[0] == 401

    entetes = {"X-Instance": serveur.cle_instance(serveur.INSTANCE)}
    faux_serveur = SimpleNamespace(should_exit=False)
    with patch.object(serveur, "SERVEUR", faux_serveur):
        with patch.object(serveur, "DATES_LANCEMENT", serveur.dates_sources()):
            code, corps = http("/api/instance/relancer", entetes, b"")
            assert code == 200 and json.loads(corps)["remplacer"] is False
        with patch.object(serveur, "DATES_LANCEMENT", []):
            with patch.object(serveur.moteur, "tours", {"tour-de-test"}):
                assert http("/api/instance/relancer", entetes, b"")[0] == 409
            assert not faux_serveur.should_exit, "la relance doit attendre un tour actif"
            code, corps = http("/api/instance/relancer", entetes, b"")
            assert code == 200 and json.loads(corps)["remplacer"] and faux_serveur.should_exit


def verifier_demarrage_moteur_indisponible():
    terminer = threading.Event()

    async def demarrer():
        await asyncio.to_thread(terminer.wait, 5)
        raise ConnectionError("Échec de démarrage simulé")

    with (patch.object(serveur, "demarrer_moteur", side_effect=demarrer),
          patch.object(serveur.moteur, "erreurs", []),
          patch.object(serveur.JOURNAL, "error"),
          pont_test(sans_moteur=False) as base):
        try:
            code, page = requete(base, "/")
            assert code == 200, "la page doit répondre pendant l'initialisation de Codex"
            jeton = re.search(r'name="jeton" content="([^"]+)"', page.decode()).group(1)
            with connect(base.replace("http://", "ws://") + "/ws", origin=base, open_timeout=5) as ws:
                ws.send(json.dumps({"jeton": jeton}))
                etat = json.loads(ws.recv(timeout=5))
                assert etat["initialisation"] and not etat["vivant"]
                terminer.set()
                etat = json.loads(ws.recv(timeout=5))
                assert not etat["initialisation"] and not etat["vivant"]
                assert "Échec de démarrage simulé" in etat["erreurs"]
            assert requete(base, "/")[0] == 200, "la page doit rester ouverte après l'échec du moteur"
        finally:
            terminer.set()


def verifier_installation_codex(http, entetes):
    """Codex CLI absent : installé par Windows après un oui, jamais autrement."""
    assert http("/api/installer-codex", None, b"")[0] == 401, "installation sans jeton : refusée"
    lancees = []

    def commande(*args, attente=60):
        lancees.append(args)
        if echec:
            raise subprocess.CalledProcessError(1, args)
        return ""

    echec = False
    with (patch.object(serveur, "_commande", side_effect=commande),
          patch.object(serveur.shutil, "which", return_value="winget"),
          patch.object(serveur, "initialiser_moteur", new_callable=AsyncMock) as demarrage):
        with patch.object(serveur, "codex_present", return_value=True):
            assert http("/api/installer-codex", entetes, b"")[0] == 409, "Codex déjà là : rien à installer"
        assert not lancees, "aucune commande tant que Codex est présent"
        with patch.object(serveur, "codex_present", side_effect=[False, True]):
            assert http("/api/installer-codex", entetes, b"")[0] == 200, "installation acceptée"
        assert lancees == [("winget", "install", *serveur.WINGET_CODEX)], f"seule la commande officielle est lancée : {lancees}"
        demarrage.assert_awaited_once()
        serveur.moteur.initialisation = False  # le vrai demarrage le remet a zero
        echec = True
        with patch.object(serveur, "codex_present", return_value=False):
            assert http("/api/installer-codex", entetes, b"")[0] == 502, "échec de l'installation : dit clairement"
    serveur.moteur.initialisation = False
    codes = [p["code"] + str(p["repare"]) for p in serveur.lire_pannes()]
    assert "codexTrue" in codes and "codexFalse" in codes, f"installation et échec au journal : {codes}"

    # Mise à jour automatique : au plus une fois par jour, et jamais bloquante.
    faites = []
    info = {"installee": "1.0.0", "derniere": "1.1.0", "age_heures": None, "delai_heures": 0, "attente_heures": 0}
    with tempfile.TemporaryDirectory() as temp:
        with (patch.object(serveur, "FICHIER_VERIF_MAJ", Path(temp) / "verif"),
              patch.dict(os.environ, PHASES_CHAT_MAJ_AUTO="1"),
              patch.object(serveur, "MOTEUR_PRIVE", None),
              patch.object(serveur, "lire_version", return_value=info),
              patch.object(serveur, "installer_version", side_effect=faites.append)):
            serveur.maj_auto()
            serveur.maj_auto()
            assert faites == ["1.1.0"], f"une seule mise à jour par jour : {faites}"
            with patch.dict(os.environ, PHASES_CHAT_MAJ_AUTO="0"):
                (Path(temp) / "verif").unlink()
                serveur.maj_auto()
            assert faites == ["1.1.0"], "mise à jour automatique coupée : rien ne s'installe"


def attendre_port(port, delai=20):
    fin = time.time() + delai
    while time.time() < fin:
        with socket.socket() as s:
            s.settimeout(0.5)
            if s.connect_ex(("127.0.0.1", port)) == 0:
                return True
        time.sleep(0.3)
    return False


def verifier_pannes():
    """Chaque panne est provoquée exprès : le chat doit s'en sortir seul ou le dire."""
    ici = Path(serveur.__file__).resolve().parent
    with tempfile.TemporaryDirectory() as profil:
        env = {**os.environ, "PHASES_CHAT_SANS_MOTEUR": "1", "LOCALAPPDATA": profil, "PYTHONIOENCODING": "utf-8"}
        ancien = Path(profil) / "ChatCodex"
        ancien.mkdir()
        (ancien / "reglages-page.json").write_text('{"dernierFil":"fil-conserve"}', encoding="utf-8")
        env.pop("PHASES_CHAT_PORT", None)
        lancer = [sys.executable, "serveur.py", "--sans-navigateur"]
        # 1. Port refusé et personne n'y répond : démarrage sur le port de secours.
        with socket.socket() as bloque:
            bloque.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            bloque.bind(("127.0.0.1", 0))
            refuse = bloque.getsockname()[1]
            with socket.socket() as libre:
                libre.bind(("127.0.0.1", 0))
                secours = libre.getsockname()[1]
            srv = subprocess.Popen(lancer, cwd=ici, env={**env, "CHAT_CODEX_PORT": str(refuse), "PHASES_CHAT_SECOURS": str(secours)})
            try:
                assert attendre_port(secours), "port refusé : le chat doit démarrer sur le port de secours"
                base = f"http://127.0.0.1:{secours}"
                jeton = re.search(r'name="jeton" content="([^"]+)"', requete(base, "/")[1].decode()).group(1)
                diag = json.loads(requete(base, "/api/diagnostic", {"X-Jeton": jeton})[1])
                reglages = json.loads(requete(base, "/api/reglages-page", {"X-Jeton": jeton})[1])
                assert reglages == {"dernierFil": "fil-conserve"} and not ancien.exists()
                assert diag["secours"] and diag["port"] == secours and diag["port_prevu"] == refuse, "le diagnostic doit dire le port de secours"
                assert any(p["code"] == "port" and p["repare"] for p in diag["pannes"]), "la panne de port doit être au journal"
            finally:
                srv.terminate()
                srv.wait(timeout=10)
                (ici / f"phases-chat-{secours}.pid").unlink(missing_ok=True)
            # 2. Aucun port de secours permis : arrêt avec un message clair, jamais une fenêtre vide.
            r = subprocess.run(lancer, cwd=ici, env={**env, "PHASES_CHAT_PORT": str(refuse)}, capture_output=True, text=True, encoding="utf-8", timeout=30)
            assert r.returncode == 1 and "a réservé le port" in r.stdout, "port refusé sans secours : message clair attendu"
        # 3. Module Python manquant : message clair.
        faux = Path(profil) / "faux-modules"
        faux.mkdir()
        (faux / "uvicorn.py").write_text('raise ImportError("absent", name="uvicorn")\n', encoding="utf-8")
        r = subprocess.run(lancer, cwd=ici, env={**env, "PYTHONPATH": str(faux)}, capture_output=True, text=True, encoding="utf-8", timeout=30)
        assert r.returncode == 1 and "il manque un module Python (uvicorn)" in r.stdout, "module manquant : message clair attendu"
        codes = [json.loads(ligne)["code"] for ligne in (Path(profil) / "PhasesChat" / "pannes.jsonl").read_text(encoding="utf-8").splitlines()]
        assert {"port", "module"} <= set(codes), f"le journal doit garder chaque panne : {codes}"

        # 4. Moteur qui tombe : relancé tout seul, trois fois au plus, jamais après un arrêt voulu.
        async def moteur_qui_tombe():
            m = serveur.Moteur()
            m.loop, m.proc = asyncio.get_running_loop(), object()
            vus, relances = [], []
            m.diffuser = vus.append

            async def fausse_relance():
                relances.append(1)
                m.initialisation = False
            with (patch.object(serveur, "relancer_moteur", fausse_relance),
                  patch.object(serveur, "FICHIER_PANNES", Path(profil) / "pannes-moteur.jsonl")):
                for _ in range(4):
                    m._fin(m.proc)
                    await asyncio.sleep(0)
                assert len(relances) == 3, f"trois relances au plus, vu {len(relances)}"
                assert vus and vus[-1]["type"] == "moteur_arrete", "après trois relances, la panne est dite"
                m.relances, m.arret_voulu = [], True
                m._fin(m.proc)
                await asyncio.sleep(0)
                assert len(relances) == 3, "un arrêt voulu ne relance pas le moteur"
        asyncio.run(moteur_qui_tombe())


def verifier_renommage():
    with patch.dict(os.environ, CHAT_CODEX_MAJ_AUTO="0"):
        os.environ.pop("PHASES_CHAT_MAJ_AUTO", None)
        assert not serveur.maj_auto_voulue()
        os.environ["PHASES_CHAT_MAJ_AUTO"] = "1"
        assert serveur.maj_auto_voulue()
        os.environ["PHASES_CHAT_MAJ_AUTO"] = ""
        assert serveur.reglage("MAJ_AUTO") == ""

    with tempfile.TemporaryDirectory() as temp:
        local = Path(temp)
        ancien, nouveau = local / "ChatCodex", local / "PhasesChat"
        assert serveur.dossier_donnees(local) == nouveau
        (ancien / "fenetre").mkdir(parents=True)
        fichiers = {"fenetre/Preferences": b'{"profil":"test"}',
                    "reglages-page.json": b'{"dernierFil":"session-test"}',
                    "pannes.jsonl": b'{"code":"port"}\n'}
        for nom, contenu in fichiers.items():
            (ancien / nom).write_bytes(contenu)

        with (patch.object(Path, "rename", side_effect=PermissionError("dossier ouvert")),
              patch.object(sys, "argv", [__file__, "--sans-navigateur"]),
              patch("sys.stderr", new_callable=io.StringIO) as sortie):
            assert serveur.dossier_donnees(local) == ancien
            assert str(ancien) in sortie.getvalue()
        assert not nouveau.exists()
        assert serveur.dossier_donnees(local) == nouveau and not ancien.exists()
        ancien.mkdir()  # une ancienne installation recrée son propre profil
        (ancien / "reglages-page.json").write_bytes(b"autre")
        assert serveur.dossier_donnees(local) == nouveau
        assert (ancien / "reglages-page.json").read_bytes() == b"autre"
        for nom, contenu in fichiers.items():
            assert (nouveau / nom).read_bytes() == contenu


def main():
    verifier_renommage()
    print("OK : ancien réglage lu, nouveau prioritaire, valeur vide respectée.")
    print("OK : dossier repris intact, refus signalé, profils coexistants préservés.")
    with pont_test() as base:
        def http(chemin, entetes=None, corps=None):
            return requete(base, chemin, entetes, corps)

        code, page = http("/")
        jeton = re.search(r'name="jeton" content="([^"]+)"', page.decode()).group(1)
        assert serveur.TITRE_FENETRE == "Phases-Chat" and "<title>Phases-Chat</title>" in page.decode()
        J = {"X-Jeton": jeton}
        url_ws = base.replace("http://", "ws://") + "/ws"

        assert code == 200 and "__JETON__" not in page.decode(), "la page doit porter un vrai jeton"
        assert http("/", {"Host": "mechant.example"})[0] == 400, "un autre Host doit etre refuse"
        assert http("/api/etat")[0] == 401, "sans jeton : refuse"
        assert http("/api/etat", {"X-Jeton": "faux"})[0] == 401, "mauvais jeton : refuse"
        assert http("/api/etat", J)[0] == 200, "bon jeton : accepte"
        assert http("/api/memoire/note?chemin=../../Windows/win.ini", J)[0] == 404, "sortie du coffre : refusee"
        # Dictee : jeton obligatoire, et seul un enregistrement audio est accepte.
        assert http("/api/dictee", None, b"RIFF")[0] == 401, "dictee sans jeton : refusee"
        assert http("/api/dictee", J, b"pas du son")[0] == 415, "dictee : contenu non audio refuse"
        with patch.object(serveur, "_commande") as commande:
            assert http("/api/version")[0] == 401, "version sans jeton : refusée"
            assert http("/api/maj", None, b"")[0] == 401, "mise à jour sans jeton : refusée"
            commande.assert_not_called()
        # Aile choisie dans le chat : seule une aile du coffre est acceptee, sinon celle devinee.
        code, corps = http("/api/memoire/obsidian?cwd=&aile=../../Windows", J)
        assert code == 200 and json.loads(corps)["aile"] == "global", "aile hors coffre : ignoree"
        assert http("/api/memoire/note?chemin=C:/Windows/win.ini", J)[0] == 404, "chemin absolu : refuse"
        assert http("/api/memoire/graphify?cwd=dossier-relatif", J)[0] == 400, "dossier relatif : refuse"
        assert http("/api/image", J, b"<script>alert(1)</script>")[0] == 415, "faux fichier image : refuse"
        assert http("/api/image", J, b"\x89PNG\r\n\x1a\n" + b"0" * 16)[0] == 200, "vraie signature PNG : acceptee"

        assert ws_ferme(url_ws, "http://mechant.example", {"jeton": jeton}), "WebSocket d'un autre site : refuse"
        assert ws_ferme(url_ws, base, {"jeton": "faux"}), "WebSocket sans le bon jeton : refuse"
        with connect(url_ws, origin=base, open_timeout=5) as ws:
            ws.send(json.dumps({"jeton": jeton}))
            assert json.loads(ws.recv(timeout=5))["type"] == "pret"
            for methode, params in [("config/value/write", {}), ("command/exec", {"command": ["calc"]}),
                                    ("mcpServer/tool/call", {"server": "mempalace", "tool": "mempalace_delete_drawer"})]:
                ws.send(json.dumps({"type": "appel", "id": 1, "method": methode, "params": params}))
                rep = json.loads(ws.recv(timeout=5))
                assert "non autoris" in rep["error"]["message"], f"{methode} doit etre refusee par la liste blanche"
        # Auto-réparation : diagnostic, réparations et réglages gardés par le serveur.
        assert http("/api/diagnostic")[0] == 401 and http("/api/reparer", None, b"{}")[0] == 401, "diagnostic et réparation sans jeton : refusés"
        code, corps = http("/api/diagnostic", J)
        assert code == 200 and json.loads(corps)["secours"] is False, "diagnostic : port habituel attendu"
        JJ = {**J, "Content-Type": "application/json"}
        assert http("/api/reparer", JJ, b'{"quoi": "format c:"}')[0] == 400, "réparation inconnue : refusée"
        assert http("/api/reparer", JJ, b'{"quoi": "moteur"}')[0] == 409, "moteur : rien à relancer en essai"
        assert http("/api/reglages-page", JJ, b'{"dernierFil": "abc"}')[0] == 200, "réglages : écriture acceptée"
        assert json.loads(http("/api/reglages-page", J)[1]) == {"dernierFil": "abc"}, "réglages : relus à l'identique"
        assert http("/api/reglages-page", JJ, json.dumps({"x": "a" * 70000}).encode())[0] == 413, "réglages trop gros : refusés"
        verifier_installation_codex(http, J)
        verifier_mise_a_jour(http, J)
        verifier_relance(http)
    verifier_demarrage_moteur_indisponible()
    verifier_pannes()
    print("OK : 20 contrôles HTTP et WebSocket.")
    print("OK : lecture de version, délai, date inconnue, échec et reprise de la mise à jour simulée.")
    print("OK : un autre dossier ou un ancien PID ne remplace pas le serveur.")
    print("OK : la page reste accessible si le moteur tarde ou échoue au démarrage.")
    print("OK : 4 pannes provoquées (port refusé, sans secours, module manquant, moteur qui tombe) et 6 contrôles d'auto-réparation.")
    print("OK : installation de Codex CLI simulée (présent, absent, échec) et mise à jour automatique une fois par jour.")


if __name__ == "__main__":
    main()
