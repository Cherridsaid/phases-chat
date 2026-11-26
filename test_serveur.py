"""Vérifie le pont local sur un port réservé au test, sans compte ni moteur Codex réel."""
import asyncio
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

import serveur


@contextmanager
def pont_test(sans_moteur=True):
    with socket.socket() as prise, tempfile.TemporaryDirectory() as temp:
        prise.bind(("127.0.0.1", 0))
        port = prise.getsockname()[1]
        base = f"http://127.0.0.1:{port}"
        service = uvicorn.Server(uvicorn.Config(serveur.app, log_level="warning"))
        with (patch.multiple(serveur, PORT=port, ORIGINES={base}, SANS_MOTEUR=sans_moteur,
                             COFFRE=None, DOSSIER_IMAGES=Path(temp) / "images",
                             FICHIER_PID=Path(temp) / "chat-codex.pid"),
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

    with (patch.dict(os.environ, CHAT_CODEX_DELAI_MAJ_HEURES="72"),
          patch.object(serveur, "_commande", side_effect=commande),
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
        marqueur = Path(autre) / "chat-codex.pid"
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


def main():
    with pont_test() as base:
        def http(chemin, entetes=None, corps=None):
            return requete(base, chemin, entetes, corps)

        code, page = http("/")
        jeton = re.search(r'name="jeton" content="([^"]+)"', page.decode()).group(1)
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
        verifier_mise_a_jour(http, J)
        verifier_relance(http)
    verifier_demarrage_moteur_indisponible()
    print("OK : 20 contrôles HTTP et WebSocket.")
    print("OK : lecture de version, délai, date inconnue, échec et reprise de la mise à jour simulée.")
    print("OK : un autre dossier ou un ancien PID ne remplace pas le serveur.")
    print("OK : la page reste accessible si le moteur tarde ou échoue au démarrage.")


if __name__ == "__main__":
    main()
