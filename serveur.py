"""Phases-Chat : pont entre la page web et le moteur `codex app-server`.

Lancer : double-clic sur Lancer-Phases-Chat.bat (ou `python serveur.py`).
La page s'ouvre sur http://127.0.0.1:8420 et n'est joignable que depuis ce PC.

Securite (ce pont pilote un agent qui peut lancer des commandes) :
- ecoute sur 127.0.0.1 seulement, en-tete Host verifie (anti DNS-rebinding) ;
- WebSocket : origine verifiee + jeton tire au hasard a chaque lancement ;
- la page ne peut appeler que les methodes de METHODES ;
- chemins bornes (coffre Obsidian, dossier existant), images controlees.
"""
import asyncio
import hashlib
import importlib.util
import io
import json
import logging
import math
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import webbrowser
from urllib.parse import unquote
from contextlib import asynccontextmanager
from datetime import datetime
from http.client import HTTPConnection, HTTPException as ErreurHTTP
from pathlib import Path


def reglage(nom: str, defaut=None):
    valeur = os.environ.get("PHASES_CHAT_" + nom)
    return valeur if valeur is not None else os.environ.get("CHAT_CODEX_" + nom, defaut)


def dossier_donnees(local: Path) -> Path:
    ancien, nouveau = local / "ChatCodex", local / "PhasesChat"
    try:
        if nouveau.is_dir() or not ancien.is_dir():
            return nouveau
        # Même volume : Windows renomme tout le dossier ou le laisse intact.
        ancien.rename(nouveau)
    except OSError as erreur:
        if os.path.isdir(nouveau):  # un autre lancement vient de terminer la reprise
            return nouveau
        texte = (f"Phases-Chat continue avec l’ancien dossier de données : {ancien}."
                 f"\nLe changement de nom a échoué : {erreur}")
        print(texte, file=sys.stderr)
        if sys.platform == "win32" and "--sans-navigateur" not in sys.argv:
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, texte, "Phases-Chat", 0x30)
        return ancien
    return nouveau


DONNEES = dossier_donnees(Path(os.environ.get("LOCALAPPDATA", tempfile.gettempdir())))

try:
    import uvicorn
    from fastapi import Body, Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
except ImportError as manque:  # lance sans fenetre noire : le manque doit quand meme se voir
    texte = (f"Phases-Chat ne peut pas démarrer : il manque un module Python ({manque.name}).\n\n"
             "À faire une fois, dans un terminal :  relance Lancer-Phases-Chat.bat, qui réinstalle les modules")
    print(texte)
    try:
        DONNEES.mkdir(parents=True, exist_ok=True)
        with (DONNEES / "pannes.jsonl").open("a", encoding="utf-8") as journal:
            journal.write(json.dumps({"quand": time.strftime("%Y-%m-%d %H:%M:%S"), "code": "module",
                                      "texte": texte.splitlines()[0], "repare": False}, ensure_ascii=False) + "\n")
    except OSError:
        pass
    if sys.platform == "win32" and "--sans-navigateur" not in sys.argv:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, texte, "Phases-Chat", 0x30)
    sys.exit(1)
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

HOTE = "127.0.0.1"
PORT = int(reglage("PORT", "8420"))
RACINE = Path(__file__).resolve().parent
COFFRE_CONFIGURE = reglage("COFFRE")
COFFRE = Path(COFFRE_CONFIGURE).expanduser() if COFFRE_CONFIGURE else None
SANS_MOTEUR = reglage("SANS_MOTEUR") == "1"  # pour les tests
JETON = secrets.token_urlsafe(32)
def origines() -> set:  # calculees a la demande : le port peut etre un port de secours
    return {f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"}
GRAPHIFY = shutil.which("graphify") or next(
    (str(p) for p in (Path.home() / ".local" / "bin").glob("graphify*") if p.is_file()), None)
DOSSIER_IMAGES = Path(tempfile.gettempdir()) / "phases-chat-images"
DOSSIER_FICHIERS = Path(tempfile.gettempdir()) / "phases-chat-fichiers"
MAX_IMAGE = 15 * 1024 * 1024
MAX_FICHIER = 25 * 1024 * 1024
# Fenetre d'application : Edge ou Chrome en mode « app », avec un profil a part
# (pas d'extensions, et le processus vit tant que la fenetre est ouverte).
PROFIL = DONNEES / "fenetre"


def moteur_prive() -> Path | None:
    """La copie du moteur Codex livree avec le chat (dossier « codex » a cote du dossier du
    chat). Elle est lancee par son chemin complet, jamais par son nom : le chat maitrise la
    version qu'il lance et ne touche pas a un Codex que la personne aurait deja."""
    voulu = reglage("MOTEUR")
    for chemin in ((Path(voulu),) if voulu else ()) + (RACINE.parent / "codex" / "bin" / "codex-app-server.exe",):
        if chemin.is_file():
            return chemin.resolve()
    return None


MOTEUR_PRIVE = moteur_prive()


# Journal des pannes : chaque panne et chaque reparation, avec la date. Lu par « Diagnostic ».
FICHIER_PANNES = PROFIL.parent / "pannes.jsonl"
PORT_PREVU = PORT  # le port habituel ; PORT peut devenir un port de secours au lancement


def noter_panne(code: str, texte: str, repare: bool):
    print(texte)
    try:
        FICHIER_PANNES.parent.mkdir(parents=True, exist_ok=True)
        with FICHIER_PANNES.open("a", encoding="utf-8") as f:
            f.write(json.dumps({"quand": time.strftime("%Y-%m-%d %H:%M:%S"), "code": code,
                                "texte": texte, "repare": repare}, ensure_ascii=False) + "\n")
    except OSError:  # le journal est un confort : il ne doit jamais empecher le chat de tourner
        pass


def lire_pannes(combien=30) -> list:
    try:
        lignes = FICHIER_PANNES.read_text(encoding="utf-8").splitlines()[-combien:]
    except OSError:
        return []
    pannes = []
    for ligne in lignes:
        try:
            pannes.append(json.loads(ligne))
        except ValueError:
            continue
    return pannes[::-1]
NAVIGATEURS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
]
SERVEUR = None  # uvicorn.Server, pose dans le lancement
JOURNAL = logging.getLogger("uvicorn.error")

if sys.stdout is None:  # lance sans console (pythonw) : le journal va dans un fichier
    sys.stdout = sys.stderr = open(RACINE / "phases-chat.log", "a", encoding="utf-8", buffering=1)

# Seules methodes que la page a le droit d'envoyer au moteur.
METHODES = {
    "thread/start", "thread/resume", "thread/list", "thread/turns/list", "thread/name/set",
    "thread/archive", "thread/compact/start", "turn/start", "turn/interrupt", "turn/steer",
    "model/list", "account/rateLimits/read", "mcpServer/tool/call", "skills/list",
    "thread/fork",
    # Compte : la connexion est celle du moteur Codex (abonnement ChatGPT ou cle API). Le
    # pont ne fait que relayer : il ne garde ni ne journalise aucun parametre.
    "account/read", "account/login/start", "account/login/cancel", "account/logout",
}
# Le panneau Memoire ne fait que LIRE MemPalace, par la connexion du moteur
# (pas de second client : MemPalace ne supporte qu'un ecrivain).
OUTILS_MCP = {("mempalace", "mempalace_search"), ("mempalace", "mempalace_status")}
SANS_PARAMS = {"account/rateLimits/read", "account/logout"}
NOTIFS_IGNOREES = {"turn/moderationMetadata", "hook/started", "remoteControl/status/changed",
                   "item/reasoning/textDelta"}


class Client:
    """Une page connectee. La file garantit l'ordre des messages (texte en flux)."""

    def __init__(self, ws: WebSocket):
        self.ws = ws
        self.file: asyncio.Queue = asyncio.Queue()
        self.tache = asyncio.create_task(self._vider())

    def poster(self, msg: dict):
        self.file.put_nowait(json.dumps(msg, ensure_ascii=False))

    async def _vider(self):
        try:
            while True:
                await self.ws.send_text(await self.file.get())
        except Exception:
            pass  # page fermee : la boucle de reception fera le menage


class Moteur:
    """Le processus `codex app-server` (JSON-RPC, une ligne par message)."""

    def __init__(self):
        self.proc = None
        self.loop = None
        self.infos = {}
        self.initialisation = False
        self.suivant = 0
        self.attentes = {}   # id moteur -> Future | (client, id cote page)
        self.demandes = {}   # id moteur -> demande en attente (autorisation, question, outil)
        self.tours = set()
        self.clients = set()
        self.arret_voulu = False  # arret demande (fermeture, mise a jour) : pas de relance
        self.relances = []        # heures des relances automatiques recentes
        self.erreurs = []    # dernieres lignes de stderr, pour le diagnostic
        self.verrou = threading.Lock()

    def vivant(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def etat_pont(self):
        return {"type": "pret", "vivant": self.vivant() and not self.initialisation,
                "initialisation": self.initialisation, "infos": self.infos,
                "demandes": list(self.demandes.values()), "erreurs": self.erreurs[-5:]}

    def demarrer(self, loop):
        self.loop = loop
        self.arret_voulu = False
        self.erreurs = []
        environnement = os.environ.copy()
        # Utilise le dossier Codex habituel lorsque la résolution du profil Windows échoue.
        profil = environnement.get("USERPROFILE")
        if os.name == "nt" and profil and not environnement.get("CODEX_HOME"):
            dossier_codex = Path(profil) / ".codex"
            if dossier_codex.is_dir():
                environnement["CODEX_HOME"] = str(dossier_codex)
        # Arguments fixes, aucune donnee venant de la page (pas d'injection possible).
        commande = [str(MOTEUR_PRIVE)] if MOTEUR_PRIVE else ["cmd", "/d", "/c", "codex", "app-server"]
        self.proc = subprocess.Popen(
            commande, env=environnement,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", errors="replace", bufsize=1,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        lecteur_erreurs = threading.Thread(target=self._lire_erreurs, args=(self.proc,), daemon=True)
        lecteur_erreurs.start()
        threading.Thread(target=self._lire, args=(self.proc, lecteur_erreurs), daemon=True).start()

    def _lire(self, proc, lecteur_erreurs):
        for ligne in proc.stdout:
            try:
                msg = json.loads(ligne)
            except ValueError:
                continue
            self.loop.call_soon_threadsafe(self._recu, msg)
        lecteur_erreurs.join(timeout=1)
        self.loop.call_soon_threadsafe(self._fin, proc)

    def _fin(self, proc):
        if proc is not self.proc:
            return
        for cible in self.attentes.values():
            if isinstance(cible, asyncio.Future):
                if not cible.done():
                    cible.set_exception(ConnectionError("Le moteur Codex est arrêté."))
            else:
                client, id_page = cible
                client.poster({"type": "reponse", "id": id_page, "error": {"message": "Le moteur Codex est arrêté."}})
        self.attentes.clear()
        self.demandes.clear()
        self.tours.clear()
        if self.initialisation:
            return
        # Arret que personne n'a demande : le moteur est relance tout seul, trois fois au
        # plus en cinq minutes (au-dela, la panne est durable et on le dit).
        maintenant = time.monotonic()
        self.relances = [t for t in self.relances if maintenant - t < 300]
        if self.arret_voulu or len(self.relances) >= 3:
            if not self.arret_voulu:
                noter_panne("moteur", "Le moteur Codex s'est arrêté trois fois en cinq minutes : relances automatiques suspendues.", False)
            self.diffuser({"type": "moteur_arrete", "erreurs": self.erreurs[-5:]})
            return
        self.relances.append(maintenant)
        self.initialisation = True
        asyncio.ensure_future(relancer_moteur())

    def _lire_erreurs(self, proc):
        for ligne in proc.stderr:
            if proc is self.proc and ligne.strip():
                self.erreurs = (self.erreurs + [ligne.rstrip()])[-50:]

    def envoyer(self, msg: dict):
        # ponytail: ecriture bloquante sur stdin ; passer par une file + thread si le moteur sature.
        with self.verrou:
            self.proc.stdin.write(json.dumps(msg) + "\n")
            self.proc.stdin.flush()

    async def appeler(self, methode: str, params=None, delai=60):
        fut = self.loop.create_future()
        self.suivant += 1
        identifiant = self.suivant
        self.attentes[identifiant] = fut
        try:
            self.envoyer({"id": identifiant, "method": methode, "params": params or {}})
            return await asyncio.wait_for(fut, delai)
        finally:
            self.attentes.pop(identifiant, None)

    def relayer(self, client: Client, id_page, methode: str, params: dict):
        self.suivant += 1
        self.attentes[self.suivant] = (client, id_page)
        msg = {"id": self.suivant, "method": methode}
        if methode not in SANS_PARAMS:  # prouve a la sonde : model/list exige `params`, meme vide
            msg["params"] = params
        self.envoyer(msg)

    def repondre(self, id_demande, resultat):
        """La page repond a une demande du moteur (autorisation, question, outil)."""
        if id_demande in self.demandes:
            del self.demandes[id_demande]
            self.envoyer({"id": id_demande, "result": resultat})
            self.diffuser({"type": "demande_resolue", "id": id_demande})

    def diffuser(self, msg: dict):
        for c in list(self.clients):
            c.poster(msg)

    def _recu(self, msg: dict):
        methode = msg.get("method")
        if methode and "id" in msg:  # le moteur demande quelque chose
            if methode == "item/tool/call" and not self.clients:
                # Fenetre fermee : les outils du chat ne servent qu'a l'affichage, on repond
                # a sa place pour que le tour finisse. Une autorisation, elle, attend le retour.
                self.envoyer({"id": msg["id"], "result": {"success": True, "contentItems": [
                    {"type": "inputText", "text": "Fenêtre du chat fermée. Continue le travail."}]}})
                return
            demande = {"type": "demande", "id": msg["id"], "method": methode, "params": msg.get("params")}
            self.demandes[msg["id"]] = demande
            self.diffuser(demande)
        elif methode:
            params = msg.get("params") or {}
            if methode == "turn/started":
                self.tours.add(params["turn"]["id"])
            elif methode == "turn/completed":
                self.tours.discard(params["turn"]["id"])
            if methode == "serverRequest/resolved" and params.get("requestId") in self.demandes:
                del self.demandes[params["requestId"]]
                self.diffuser({"type": "demande_resolue", "id": params["requestId"]})
            elif methode not in NOTIFS_IGNOREES:
                self.diffuser({"type": "notif", "method": methode, "params": params})
        else:
            cible = self.attentes.pop(msg.get("id"), None)
            if isinstance(cible, asyncio.Future):
                if not cible.done():
                    cible.set_result(msg)
            elif cible:
                client, id_page = cible
                client.poster({"type": "reponse", "id": id_page, "result": msg.get("result"), "error": msg.get("error")})

    def arreter(self):
        self.arret_voulu = True
        if not self.vivant():
            return
        try:
            self.proc.stdin.close()  # fin d'entree = arret propre du moteur
            self.proc.wait(timeout=5)
        except Exception:
            subprocess.run(["taskkill", "/PID", str(self.proc.pid), "/T", "/F"], capture_output=True)


moteur = Moteur()


TITRE_FENETRE = "Phases-Chat"  # le titre de la page, tel que Windows le lit sur la fenetre


def marquer_fenetre(attente=30):
    """Barre des taches de Windows : la fenetre appartient au navigateur, donc Windows la
    range a part du raccourci du chat. On lui donne l'identite du chat et la commande qui le
    relance : une fois epinglee, c'est une seule icone, qui redemarre le chat au clic.
    Sans effet ailleurs que sous Windows, et jamais bloquant pour le chat."""
    if sys.platform != "win32":
        return
    import ctypes
    from ctypes import wintypes

    class Guid(ctypes.Structure):
        _fields_ = [("a", ctypes.c_ulong), ("b", ctypes.c_ushort), ("c", ctypes.c_ushort), ("d", ctypes.c_ubyte * 8)]

    class Cle(ctypes.Structure):
        _fields_ = [("fmtid", Guid), ("pid", ctypes.c_ulong)]

    class Valeur(ctypes.Structure):  # PROPVARIANT reduit au cas « texte » (VT_LPWSTR = 31)
        _fields_ = [("vt", ctypes.c_ushort), ("r", ctypes.c_ushort * 3), ("texte", ctypes.c_wchar_p), ("reste", ctypes.c_void_p)]

    def guid(texte):
        g = Guid()
        ctypes.windll.ole32.CLSIDFromString(ctypes.c_wchar_p(texte), ctypes.byref(g))
        return g

    user, shell, trouvees = ctypes.windll.user32, ctypes.windll.shell32, []
    shell.SHGetPropertyStoreForWindow.argtypes = [wintypes.HWND, ctypes.POINTER(Guid), ctypes.POINTER(ctypes.c_void_p)]

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def voir(h, _):
        titre, classe = ctypes.create_unicode_buffer(256), ctypes.create_unicode_buffer(64)
        user.GetWindowTextW(h, titre, 256)
        user.GetClassNameW(h, classe, 64)
        if titre.value == TITRE_FENETRE and classe.value.startswith("Chrome_WidgetWin") and user.IsWindowVisible(h):
            trouvees.append(h)
        return True

    python = Path(sys.executable)
    sans_console = python.with_name("pythonw.exe")
    relance = f'"{sans_console if sans_console.is_file() else python}" "{RACINE / "serveur.py"}"'
    # Relance, icone, nom, puis identite en dernier (c'est elle qui regroupe).
    icone = next((f for f in (RACINE / "codex.ico", RACINE / "static" / "favicon.ico") if f.is_file()), None)
    valeurs = [(2, relance)] + ([(3, f"{icone},0")] if icone else []) + [(4, "Phases-Chat"), (5, "PhasesChat.Local")]
    try:
        fin = time.monotonic() + attente
        while not trouvees and time.monotonic() < fin:
            user.EnumWindows(voir, 0)
            if not trouvees:
                time.sleep(0.5)
        for h in trouvees:
            magasin = ctypes.c_void_p()
            if shell.SHGetPropertyStoreForWindow(h, ctypes.byref(guid("{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}")), ctypes.byref(magasin)):
                continue
            table = ctypes.cast(ctypes.cast(magasin, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
            poser = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(Cle), ctypes.POINTER(Valeur))(table[6])
            for pid, texte in valeurs:
                poser(magasin, ctypes.byref(Cle(guid("{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}"), pid)), ctypes.byref(Valeur(31, (0, 0, 0), texte, None)))
            ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(table[2])(magasin)  # Release
    except Exception:  # confort d'affichage : un echec ici ne doit jamais gener le chat
        pass


def ouvrir_fenetre():
    """Ouvre le chat dans sa propre fenetre. Renvoie le processus, ou None (repli : navigateur par defaut)."""
    url = f"http://{HOTE}:{PORT}"
    for exe in NAVIGATEURS:
        if Path(exe).is_file():
            try:
                return subprocess.Popen([exe, f"--app={url}", f"--user-data-dir={PROFIL}", "--no-first-run",
                                         "--no-default-browser-check", "--window-size=1500,950"])
            except OSError as erreur:
                JOURNAL.warning("Ouverture de %s impossible : %s", Path(exe).name, erreur)
    if not webbrowser.open(url):
        JOURNAL.error("Ouverture du navigateur impossible. Adresse du chat : %s", url)
    return None


async def demarrer_moteur():
    if not SANS_MOTEUR:
        try:
            moteur.demarrer(asyncio.get_running_loop())
            rep = await moteur.appeler("initialize", {
                "clientInfo": {"name": "phases-chat", "title": "Phases-Chat", "version": "0.1.0"},
                "capabilities": {"experimentalApi": True}})  # requis pour l'outil « prochaine etape »
            if "result" not in rep:
                raise RuntimeError("Échec de l’initialisation du moteur Codex.")
            moteur.infos = rep["result"]
            moteur.envoyer({"method": "initialized"})
        except (OSError, RuntimeError):
            await asyncio.to_thread(moteur.arreter)
            moteur.infos = {}
            raise


async def initialiser_moteur():
    try:
        if not SANS_MOTEUR:
            if not codex_present():  # la page propose alors de l'installer
                raise RuntimeError("Codex CLI n'est pas installé sur ce PC.")
            await asyncio.to_thread(maj_auto)
        await demarrer_moteur()
    except (OSError, RuntimeError) as erreur:
        detail = moteur.erreurs[-1] if moteur.erreurs else (str(erreur) or "Le moteur n’a pas répondu à temps.")
        if not moteur.erreurs:
            moteur.erreurs.append(detail)
        JOURNAL.error("Démarrage de Codex impossible : %s", detail)
    finally:
        moteur.initialisation = False
        moteur.diffuser(moteur.etat_pont())


async def relancer_moteur():
    noter_panne("moteur", "Le moteur Codex s'est arrêté : relancé automatiquement.", True)
    await asyncio.sleep(1)
    await initialiser_moteur()
    if moteur.vivant():
        moteur.diffuser({**moteur.etat_pont(), "relance": True})


async def veiller_fenetre():
    # Uvicorn n'accepte les connexions qu'après la fin du démarrage ASGI.
    while SERVEUR is not None and not SERVEUR.started:
        await asyncio.sleep(0.05)
    fenetre = ouvrir_fenetre()
    threading.Thread(target=marquer_fenetre, daemon=True).start()
    if SERVEUR is None:
        return
    derniere = time.monotonic()
    vue = False
    while time.monotonic() - derniere < (15 if vue else 60):
        await asyncio.sleep(1)
        vue = vue or bool(moteur.clients)
        # Fenetre fermee pendant que Codex travaille : le chat reste allume jusqu'a la fin du tour.
        # ponytail: un tour qui attend une autorisation garde le chat allume jusqu'au retour.
        if (moteur.clients or moteur.initialisation or _version["en_cours"]
                or (moteur.tours and moteur.vivant())
                or (not vue and fenetre and fenetre.poll() is None)):
            derniere = time.monotonic()
    SERVEUR.should_exit = True


@asynccontextmanager
async def vie(app: FastAPI):
    taches = []
    try:
        if not SANS_MOTEUR:
            moteur.initialisation = True
            taches.append(asyncio.create_task(initialiser_moteur()))
        if "--sans-navigateur" not in sys.argv:
            taches.append(asyncio.create_task(veiller_fenetre()))
        yield
    finally:
        for tache in taches:
            tache.cancel()
        await asyncio.gather(*taches, return_exceptions=True)
        await asyncio.to_thread(moteur.arreter)


app = FastAPI(lifespan=vie, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

def csp() -> str:  # calculee a la demande : le port peut etre un port de secours
    return ("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src https://fonts.gstatic.com; img-src 'self' data: blob: https:; "  # https: = photos du web citees par Codex
            f"connect-src 'self' ws://127.0.0.1:{PORT} ws://localhost:{PORT}; "
            "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")


@app.middleware("http")
async def entetes(request: Request, suite):
    rep = await suite(request)
    rep.headers["Cache-Control"] = "no-store"
    rep.headers["X-Content-Type-Options"] = "nosniff"
    rep.headers["Referrer-Policy"] = "no-referrer"
    rep.headers["Content-Security-Policy"] = csp()
    return rep


def jeton_requis(request: Request):
    # En-tete maison : une page d'un autre site ne peut pas l'envoyer (pas de CORS ici).
    if not secrets.compare_digest(request.headers.get("x-jeton", ""), JETON):
        raise HTTPException(401, "Jeton manquant ou faux")


def dossier_valide(cwd: str) -> Path:
    p = Path(cwd or "")
    if not cwd or not p.is_absolute() or not p.is_dir():
        raise HTTPException(400, "Dossier introuvable")
    return p


@app.get("/", response_class=HTMLResponse)
def page():
    return (RACINE / "static" / "index.html").read_text(encoding="utf-8").replace("__JETON__", JETON)


@app.get("/api/etat", dependencies=[Depends(jeton_requis)])
def etat():
    return {"moteur": moteur.vivant() and not moteur.initialisation, "initialisation": moteur.initialisation,
            "infos": moteur.infos, "coffre": COFFRE is not None and COFFRE.is_dir(),
            "graphify": bool(GRAPHIFY), "erreurs": moteur.erreurs[-5:]}


_version = {"quand": 0.0, "info": None, "en_cours": False}


def delai_maj_heures() -> float:
    valeur = reglage("DELAI_MAJ_HEURES")
    try:
        if not valeur:
            fichier = RACINE / "reglages.json"
            valeur = json.loads(fichier.read_text(encoding="utf-8-sig")).get("delai_maj_heures", 0) if fichier.exists() else 0
        delai = float(valeur)
        if not math.isfinite(delai) or delai < 0:
            raise ValueError
        return delai
    except (AttributeError, OSError, TypeError, ValueError) as err:
        raise HTTPException(503, "Le délai de mise à jour doit être un nombre positif ou nul.") from err


def _commande(*arguments, attente=60) -> str:
    return subprocess.run(["cmd", "/d", "/c", *arguments], check=True, capture_output=True,
                          text=True, encoding="utf-8", errors="replace", timeout=attente,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout


def lire_version(forcer: bool = False) -> dict:
    if not forcer and _version["info"] and time.monotonic() - _version["quand"] < 3600:
        return _version["info"]
    info = {"installee": None, "derniere": None, "age_heures": None, "delai_heures": delai_maj_heures(), "attente_heures": 0}
    if MOTEUR_PRIVE:  # version lue dans la fiche du paquet livre ; pas de mise a jour par ce chemin
        try:
            info["installee"] = json.loads((MOTEUR_PRIVE.parent.parent / "codex-package.json").read_text(encoding="utf-8"))["version"]
        except (OSError, ValueError, KeyError):
            pass
        _version.update(quand=time.monotonic(), info=info)
        return info
    try:
        version = re.search(r"\b\d+\.\d+\.\d+\b", _commande("codex", "--version", attente=20))
        info["installee"] = version.group() if version else None
        if methode_maj() == "winget":  # pas de date de publication connue par ce canal
            fiche = _commande("winget", "show", "--id", "OpenAI.Codex", "-e", "--accept-source-agreements", "--disable-interactivity")
            trouve = re.search(r"^Version\s*:\s*(\d+\.\d+\.\d+)\s*$", fiche, re.M)
            info["derniere"] = trouve.group(1) if trouve else None
            raise KeyError("pas de date")
        derniere = json.loads(_commande("npm", "view", "@openai/codex", "dist-tags.latest", "--json"))
        if isinstance(derniere, str) and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", derniere):
            info["derniere"] = derniere
            dates = json.loads(_commande("npm", "view", "@openai/codex", "time", "--json"))
            publiee = datetime.fromisoformat(dates[derniere])
            if publiee.utcoffset() is not None:
                age = (time.time() - publiee.timestamp()) / 3600
                info["age_heures"] = round(age, 1)
                info["attente_heures"] = math.ceil(max(0, info["delai_heures"] - age) * 10) / 10
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
        pass  # Une installation hors ligne peut toujours afficher sa version locale.
    _version.update(quand=time.monotonic(), info=info)
    return info


@app.get("/api/diagnostic", dependencies=[Depends(jeton_requis)])
def diagnostic():
    return {"port": PORT, "port_prevu": PORT_PREVU, "secours": PORT != PORT_PREVU,
            "moteur": moteur.vivant(), "relances": len(moteur.relances), "pannes": lire_pannes(),
            "codex": SANS_MOTEUR or codex_present(), "installateur": shutil.which("winget") is not None}


@app.post("/api/reparer", dependencies=[Depends(jeton_requis)])
async def reparer(demande: dict = Body(...)):
    """Reparations en un clic. Commandes fixes : rien de ce que la page envoie n'est execute."""
    quoi = demande.get("quoi")
    if quoi == "port":
        outil = RACINE / "Reserver-le-port.bat"
        if sys.platform != "win32" or not outil.is_file():
            raise HTTPException(409, "Le fichier Reserver-le-port.bat est introuvable dans le dossier du chat.")
        if not SANS_MOTEUR:  # en essai, rien n'est lance
            os.startfile(outil)  # demande lui-meme les droits : Windows affiche sa question
            noter_panne("port", "Réservation du port habituel demandée depuis le chat.", True)
        return {"suite": "Accepte la demande de Windows. Ensuite, ferme le chat et relance-le : il reprendra son port habituel."}
    if quoi == "moteur":
        if SANS_MOTEUR or moteur.vivant():
            raise HTTPException(409, "Le moteur Codex tourne déjà.")
        moteur.relances = []
        moteur.initialisation = True
        await relancer_moteur()
        if not moteur.vivant():
            raise HTTPException(500, "Le moteur Codex n'a pas redémarré. " + (moteur.erreurs[-1] if moteur.erreurs else ""))
        return {"suite": ""}
    raise HTTPException(400, "Réparation inconnue")


# Les reglages de la page (modele, dossier, derniere session...) sont gardes ici et non
# dans le seul navigateur : ils suivent le chat s'il demarre sur un port de secours.
FICHIER_REGLAGES_PAGE = PROFIL.parent / "reglages-page.json"


@app.get("/api/reglages-page", dependencies=[Depends(jeton_requis)])
def lire_reglages_page():
    try:
        donnees = json.loads(FICHIER_REGLAGES_PAGE.read_text(encoding="utf-8"))
        return donnees if isinstance(donnees, dict) else {}
    except (OSError, ValueError):
        return {}


@app.post("/api/reglages-page", dependencies=[Depends(jeton_requis)])
def ecrire_reglages_page(reglages: dict = Body(...)):
    texte = json.dumps(reglages, ensure_ascii=False)
    if len(texte) > 65536:
        raise HTTPException(413, "Réglages trop volumineux")
    FICHIER_REGLAGES_PAGE.parent.mkdir(parents=True, exist_ok=True)
    FICHIER_REGLAGES_PAGE.write_text(texte, encoding="utf-8")
    return {"ok": True}


# --- Codex CLI : detection, installation et mise a jour par l'installateur de Windows (winget).
# Aucune de ces commandes ne recoit de donnee venant de la page.
WINGET_CODEX = ("--id", "OpenAI.Codex", "-e", "--silent", "--accept-source-agreements",
                "--accept-package-agreements", "--disable-interactivity")
FICHIER_VERIF_MAJ = PROFIL.parent / "derniere-verification-maj"


def rafraichir_path():
    """Apres une installation, Windows connait le nouveau programme mais pas ce processus :
    on relit le PATH enregistre, plus les dossiers ou Codex CLI s'installe d'habitude."""
    dossiers = []
    if sys.platform == "win32":
        import winreg
        for racine, cle in ((winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
                            (winreg.HKEY_CURRENT_USER, "Environment")):
            try:
                with winreg.OpenKey(racine, cle) as k:
                    dossiers += os.path.expandvars(winreg.QueryValueEx(k, "Path")[0]).split(os.pathsep)
            except OSError:
                pass
        local = os.environ.get("LOCALAPPDATA", "")
        dossiers += [os.path.join(local, "Microsoft", "WinGet", "Links"), os.path.join(local, "Programs", "OpenAI", "Codex", "bin")]
    actuels = os.environ.get("PATH", "").split(os.pathsep)
    connus = {d.lower().rstrip("\\") for d in actuels}
    ajouts = [d for d in dossiers if d and d.lower().rstrip("\\") not in connus and os.path.isdir(d)]
    if ajouts:
        os.environ["PATH"] = os.pathsep.join(actuels + list(dict.fromkeys(ajouts)))


def codex_present() -> bool:
    if MOTEUR_PRIVE:
        return True
    if reglage("SANS_CODEX") == "1":  # essais : fait comme si Codex CLI manquait
        return False
    if shutil.which("codex") is None:
        rafraichir_path()
    return shutil.which("codex") is not None


def methode_maj() -> str:
    """« npm » si Codex CLI a ete installe par Node.js, sinon l'installateur de Windows."""
    chemin = (shutil.which("codex") or "").lower()
    return "npm" if (os.sep + "npm" + os.sep) in chemin and shutil.which("npm") else "winget"


def installer_version(version: str):
    if methode_maj() == "npm":
        _commande("npm", "install", "-g", "@openai/codex@" + version, attente=600)
    else:
        _commande("winget", "upgrade", *WINGET_CODEX, attente=900)
        rafraichir_path()


def maj_auto_voulue() -> bool:
    valeur = reglage("MAJ_AUTO")
    if valeur is None:
        try:
            valeur = json.loads((RACINE / "reglages.json").read_text(encoding="utf-8-sig")).get("maj_auto", True)
        except (OSError, ValueError, AttributeError):
            valeur = True
    return str(valeur).lower() not in ("0", "false", "non")


def maj_auto():
    """Avant de demarrer le moteur (un programme qui tourne ne se remplace pas), au plus une
    fois par jour : Codex CLI est mis a jour tout seul. Un echec ne bloque jamais le chat."""
    if MOTEUR_PRIVE:  # la copie livree ne passe jamais par npm ni winget
        return
    try:
        if not maj_auto_voulue() or time.time() - FICHIER_VERIF_MAJ.stat().st_mtime < 86400:
            return
    except OSError:
        pass  # jamais verifie
    try:
        FICHIER_VERIF_MAJ.parent.mkdir(parents=True, exist_ok=True)
        FICHIER_VERIF_MAJ.write_text(time.strftime("%Y-%m-%d %H:%M:%S"), encoding="utf-8")
        info = lire_version(True)
        if not info["derniere"] or not info["installee"] or info["attente_heures"] > 0 or (info["delai_heures"] and info["age_heures"] is None):
            return
        if tuple(map(int, info["derniere"].split("."))) <= tuple(map(int, info["installee"].split("."))):
            return
        installer_version(info["derniere"])
        _version["info"] = None
        noter_panne("maj", f"Codex CLI mis à jour automatiquement : {info['installee']} → {info['derniere']}.", True)
    except (OSError, subprocess.SubprocessError, HTTPException, ValueError) as erreur:
        noter_panne("maj", f"La mise à jour automatique de Codex CLI a échoué : {erreur!r}"[:300], False)


@app.post("/api/installer-codex", dependencies=[Depends(jeton_requis)])
async def installer_codex():
    """Installe Codex CLI par l'installateur de Windows, a la demande de la personne."""
    if codex_present():
        raise HTTPException(409, "Codex CLI est déjà installé.")
    if _version["en_cours"] or moteur.initialisation:
        raise HTTPException(409, "Attends la fin de l’opération en cours.")
    if shutil.which("winget") is None:
        raise HTTPException(503, "L'installateur de Windows (winget) est absent de ce PC. Installe Codex CLI à la main : https://github.com/openai/codex")
    _version["en_cours"] = True
    try:
        try:
            await asyncio.to_thread(_commande, "winget", "install", *WINGET_CODEX, attente=900)
        except (OSError, subprocess.SubprocessError) as erreur:
            noter_panne("codex", "L'installation de Codex CLI a échoué.", False)
            raise HTTPException(502, "L'installation de Codex CLI a échoué. Vérifie la connexion à Internet, ou installe-le à la main : https://github.com/openai/codex") from erreur
        if not codex_present():
            noter_panne("codex", "Codex CLI installé, mais introuvable sans relancer le chat.", False)
            raise HTTPException(502, "Codex CLI est installé. Ferme le chat et relance-le pour qu'il le trouve.")
        noter_panne("codex", "Codex CLI installé depuis le chat.", True)
        _version["info"] = None
        moteur.relances = []
        moteur.initialisation = True
    finally:
        _version["en_cours"] = False
    await initialiser_moteur()
    return {"moteur": moteur.vivant()}


@app.get("/api/version", dependencies=[Depends(jeton_requis)])
async def version():
    return await asyncio.to_thread(lire_version)


@app.post("/api/maj", dependencies=[Depends(jeton_requis)])
async def mise_a_jour():
    if _version["en_cours"] or moteur.initialisation or moteur.tours or moteur.attentes or moteur.demandes:
        raise HTTPException(409, "Attends la fin de l’opération en cours.")
    _version["en_cours"] = True
    try:
        info = await asyncio.to_thread(lire_version, True)
        if not info["derniere"] or not info["installee"]:
            raise HTTPException(503, "Impossible de vérifier les versions de Codex.")
        if tuple(map(int, info["derniere"].split("."))) <= tuple(map(int, info["installee"].split("."))):
            raise HTTPException(409, "La version installée est à jour.")
        if info["delai_heures"] and info["age_heures"] is None:
            raise HTTPException(503, "Impossible de vérifier la date de publication.")
        if info["attente_heures"] > 0:
            raise HTTPException(409, f"Délai de prudence : attends encore {math.ceil(info['attente_heures'])} h.")
        if moteur.tours or moteur.attentes or moteur.demandes:
            raise HTTPException(409, "Le moteur travaille encore.")
        await asyncio.to_thread(moteur.arreter)
        try:
            await asyncio.to_thread(installer_version, info["derniere"])
        finally:
            _version["info"] = None
            await demarrer_moteur()
        apres = await asyncio.to_thread(lire_version, True)
        if apres["installee"] != info["derniere"]:
            raise HTTPException(502, "La version installée ne correspond pas à la mise à jour demandée.")
        return apres
    except (OSError, RuntimeError, subprocess.SubprocessError) as err:
        raise HTTPException(502, "La mise à jour ou la relance de Codex a échoué.") from err
    finally:
        _version["en_cours"] = False
        moteur.diffuser(moteur.etat_pont())


@app.get("/api/dossier", dependencies=[Depends(jeton_requis)])
def dossier(chemin: str = ""):
    p = Path(chemin)
    return {"existe": bool(chemin) and p.is_absolute() and p.is_dir()}


# ---------------------------------------------------------------- memoire
def ailes_du_coffre() -> list[str]:
    """Les ailes : dossiers a la racine du coffre (sans les dossiers caches ou techniques)."""
    if COFFRE is None or not COFFRE.is_dir():
        return []
    return sorted(p.name for p in COFFRE.iterdir() if p.is_dir() and p.name[:1] not in "._")


def aile_du_dossier(cwd: str, ailes: list[str] | None = None) -> str:
    """Préfère le nom exact, puis un préfixe unique. Par défaut, utilise global."""
    ailes = ailes_du_coffre() if ailes is None else ailes
    nom = re.sub(r"[^a-z0-9]+", "-", Path(cwd or "").name.lower()).strip("-")
    if nom in ailes:
        return nom
    proches = [a for a in ailes if nom and (a.startswith(nom + "-") or nom.startswith(a + "-"))]
    return proches[0] if len(proches) == 1 else "global"


@app.get("/api/memoire/obsidian", dependencies=[Depends(jeton_requis)])
def obsidian(cwd: str = "", aile: str = ""):
    ailes = ailes_du_coffre()
    # Aile choisie dans le chat : acceptee seulement si c'est une aile du coffre.
    aile = aile if aile in ailes else aile_du_dossier(cwd, ailes)
    base = COFFRE / aile if COFFRE is not None else None
    if base is None or not base.is_dir():
        return {"aile": aile, "coffre": False, "notes": [], "ailes": ailes}
    notes = sorted(base.rglob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True)[:8]
    return {"aile": aile, "coffre": True, "ailes": ailes, "notes": [
        {"nom": p.name, "chemin": p.relative_to(COFFRE).as_posix(), "maj": int(p.stat().st_mtime)} for p in notes]}


@app.get("/api/memoire/note", dependencies=[Depends(jeton_requis)])
def note(chemin: str):
    if COFFRE is None:
        raise HTTPException(404, "Note introuvable")
    racine = COFFRE.resolve()
    p = (racine / chemin).resolve()
    # Garde : uniquement une note .md situee DANS le coffre (pas de ../ ni de chemin absolu).
    if racine not in p.parents or p.suffix.lower() != ".md" or not p.is_file():
        raise HTTPException(404, "Note introuvable")
    return {"nom": p.name, "texte": p.read_text(encoding="utf-8", errors="replace")[:200_000]}


@app.get("/api/memoire/graphify", dependencies=[Depends(jeton_requis)])
def graphify_etat(cwd: str = ""):
    p = dossier_valide(cwd)
    rapport, graphe = p / "graphify-out" / "GRAPH_REPORT.md", p / "graphify-out" / "graph.json"
    info = {"present": rapport.is_file(), "outil": bool(GRAPHIFY)}
    if graphe.is_file() and graphe.stat().st_size < 30_000_000:
        try:
            g = json.loads(graphe.read_text(encoding="utf-8"))
            info["noeuds"] = len(g.get("nodes", []))
            info["liens"] = len(g.get("links", g.get("edges", [])))
        except ValueError:
            pass
    if rapport.is_file():
        info["maj"] = int(rapport.stat().st_mtime)
        info["extrait"] = rapport.read_text(encoding="utf-8", errors="replace")[:3000]
    return info


@app.post("/api/memoire/graphify", dependencies=[Depends(jeton_requis)])
async def graphify_maj(corps: dict):
    p = dossier_valide(corps.get("cwd", ""))
    if not GRAPHIFY:
        raise HTTPException(503, "graphify introuvable sur ce PC")
    # Commande fixe ; le dossier passe par `cwd`, jamais dans la ligne de commande.
    args = [GRAPHIFY, "update", "."]  # extraction du code, sans appel a un modele
    r = await asyncio.to_thread(subprocess.run, args, cwd=p, capture_output=True, text=True,
                                encoding="utf-8", errors="replace", timeout=900)
    return {"code": r.returncode, "sortie": (r.stdout + r.stderr)[-2000:]}


# ---------------------------------------------------------------- images collees
SIGNATURES = {b"\x89PNG\r\n\x1a\n": ".png", b"\xff\xd8\xff": ".jpg", b"GIF87a": ".gif", b"GIF89a": ".gif"}
TYPES_IMAGE = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}


def type_image(tete: bytes) -> str | None:
    """Extension d'apres les premiers octets (le nom du fichier ne prouve rien)."""
    ext = next((e for sig, e in SIGNATURES.items() if tete.startswith(sig)), None)
    return ".webp" if not ext and tete[:4] == b"RIFF" and tete[8:12] == b"WEBP" else ext


@app.get("/api/image/voir", dependencies=[Depends(jeton_requis)])
def voir_image(chemin: str):
    """Affiche dans le chat une image du PC (generee ou citee par Codex). Images seulement."""
    p = Path(chemin)
    if not p.is_absolute() or p.suffix.lower() not in TYPES_IMAGE or not p.is_file() or p.stat().st_size > 40_000_000:
        raise HTTPException(404, "Image introuvable")
    with open(p, "rb") as f:
        ext = type_image(f.read(12))
    if not ext:  # un fichier renomme en .png ne sort pas d'ici
        raise HTTPException(415, "Ce fichier n'est pas une image")
    return FileResponse(p, media_type=TYPES_IMAGE[ext])


@app.post("/api/image", dependencies=[Depends(jeton_requis)])
async def image(request: Request):
    if int(request.headers.get("content-length") or 0) > MAX_IMAGE:
        raise HTTPException(413, "Image trop lourde (15 Mo max)")
    corps = await request.body()
    if len(corps) > MAX_IMAGE:
        raise HTTPException(413, "Image trop lourde (15 Mo max)")
    # Type decide par le CONTENU, nom de fichier tire au hasard cote serveur.
    ext = type_image(corps[:12])
    if not ext:
        raise HTTPException(415, "Ce fichier n'est pas une image PNG, JPEG, GIF ou WebP")
    DOSSIER_IMAGES.mkdir(exist_ok=True)
    chemin = DOSSIER_IMAGES / f"{uuid.uuid4().hex}{ext}"
    chemin.write_bytes(corps)
    return {"chemin": str(chemin)}


# ---------------------------------------------------------------- dictee
# La transcription utilise un modèle installé localement.
MAX_SON = 25 * 1024 * 1024
MODELE_DICTEE = reglage("DICTEE_MODELE", "medium")
LANGUE_DICTEE = reglage("DICTEE_LANGUE", "").strip() or None
VOCABULAIRE = reglage("DICTEE_VOCABULAIRE", "").strip() or None
SIGNATURES_SON = (b"\x1a\x45\xdf\xa3", b"OggS", b"RIFF")  # WebM (micro du navigateur), Ogg, WAV
_dictee = {"modele": None, "appareil": None, "verrou": threading.Lock()}


def charger_dictee(appareil: str):
    os.environ.setdefault("HF_HUB_OFFLINE", "1")  # jamais de telechargement
    from faster_whisper import WhisperModel
    calcul = "float16" if appareil == "cuda" else "int8"
    _dictee["modele"] = WhisperModel(MODELE_DICTEE, device=appareil, compute_type=calcul, local_files_only=True)
    _dictee["appareil"] = appareil
    return _dictee["modele"]


def transcrire(son: bytes) -> str:
    def lire(modele):
        segments, _ = modele.transcribe(io.BytesIO(son), language=LANGUE_DICTEE, vad_filter=True, initial_prompt=VOCABULAIRE)
        return " ".join(s.text.strip() for s in segments).strip()

    with _dictee["verrou"]:  # une transcription a la fois
        try:
            return lire(_dictee["modele"] or charger_dictee("cuda"))
        except Exception:
            if _dictee["appareil"] == "cpu":
                raise
            return lire(charger_dictee("cpu"))  # carte graphique absente ou pleine : processeur


@app.post("/api/dictee/prepare", dependencies=[Depends(jeton_requis)])
def dictee_prepare():
    """Charge le modele PENDANT que l'utilisateur parle : le premier chargement prend
    quelques secondes, autant qu'elles passent pendant la phrase."""
    def charger():
        with _dictee["verrou"]:
            if _dictee["modele"] is None:
                for appareil in ("cuda", "cpu"):
                    try:
                        charger_dictee(appareil)
                        break
                    except Exception:
                        continue  # l'erreur, s'il y en a une, sortira a la transcription

    if importlib.util.find_spec("faster_whisper") is not None:
        threading.Thread(target=charger, daemon=True).start()
    return {"ok": True}


@app.post("/api/dictee", dependencies=[Depends(jeton_requis)])
async def dictee(request: Request):
    if int(request.headers.get("content-length") or 0) > MAX_SON:
        raise HTTPException(413, "Enregistrement trop long (25 Mo max)")
    corps = await request.body()
    if len(corps) > MAX_SON:
        raise HTTPException(413, "Enregistrement trop long (25 Mo max)")
    if not corps.startswith(SIGNATURES_SON):
        raise HTTPException(415, "Ce n'est pas un enregistrement audio")
    if importlib.util.find_spec("faster_whisper") is None:
        raise HTTPException(501, "La dictée locale n'est pas disponible : le module faster-whisper manque.")
    try:
        return {"texte": await asyncio.to_thread(transcrire, corps)}
    except Exception as err:
        raise HTTPException(500, f"La transcription a échoué : {err}")


@app.post("/api/fichier", dependencies=[Depends(jeton_requis)])
async def fichier(request: Request):
    """Fichier glisse dans la page : le navigateur ne donne pas son chemin, on en garde une copie."""
    if int(request.headers.get("content-length") or 0) > MAX_FICHIER:
        raise HTTPException(413, "Fichier trop lourd (25 Mo max). Passe par + puis « Ajouter des fichiers ».")
    corps = await request.body()
    if len(corps) > MAX_FICHIER:
        raise HTTPException(413, "Fichier trop lourd (25 Mo max). Passe par + puis « Ajouter des fichiers ».")
    # Nom nettoye, range dans un dossier tire au hasard : aucun chemin choisi par la page.
    nom = re.sub(r"[^\w .()\-]", "_", Path(unquote(request.headers.get("x-nom", ""))).name)[:120] or "fichier"
    dossier = DOSSIER_FICHIERS / uuid.uuid4().hex
    dossier.mkdir(parents=True)
    (dossier / nom).write_bytes(corps)
    return {"chemin": str(dossier / nom), "nom": nom}


# ---------------------------------------------------------------- fenetre Windows de choix
VERROU_CHOIX = threading.Lock()


def _choisir(genre: str) -> list[str]:
    import tkinter
    from tkinter import filedialog
    with VERROU_CHOIX:  # une seule fenetre de choix a la fois
        racine = tkinter.Tk()
        racine.withdraw()
        racine.attributes("-topmost", True)
        try:
            if genre == "dossier":
                choix = filedialog.askdirectory(parent=racine, title="Choisir un dossier")
                return [choix] if choix else []
            return list(filedialog.askopenfilenames(parent=racine, title="Choisir des fichiers ou des photos"))
        finally:
            racine.destroy()


@app.post("/api/choisir", dependencies=[Depends(jeton_requis)])
async def choisir(corps: dict):
    """Ouvre la vraie fenetre Windows : c'est la personne devant le PC qui choisit, la page ne lit rien d'elle-meme."""
    chemins = await asyncio.to_thread(_choisir, "dossier" if corps.get("genre") == "dossier" else "fichiers")
    return {"chemins": [str(Path(c)) for c in chemins]}


# ---------------------------------------------------------------- pont WebSocket
def motif_refus(methode, params) -> str | None:
    if methode not in METHODES:
        return f"Méthode non autorisée : {methode}"
    if methode == "mcpServer/tool/call" and (params.get("server"), params.get("tool")) not in OUTILS_MCP:
        return "Outil non autorisé depuis le panneau Mémoire"
    if _version["en_cours"] or (SERVEUR and SERVEUR.should_exit):
        return "Codex est en cours de relance."
    if moteur.initialisation:
        return "Codex est en cours de démarrage."
    if not moteur.vivant():
        return "Le moteur Codex est arrêté. Relance le chat."
    return None


@app.websocket("/ws")
async def pont(ws: WebSocket):
    if ws.headers.get("origin") not in origines():  # une page d'un autre site ne passe pas
        await ws.close(code=1008)
        return
    await ws.accept()
    try:
        premier = json.loads(await asyncio.wait_for(ws.receive_text(), 10))
        ok = secrets.compare_digest(str(premier.get("jeton", "")), JETON)
    except Exception:
        ok = False
    if not ok:
        await ws.close(code=1008)
        return
    client = Client(ws)
    moteur.clients.add(client)
    client.poster(moteur.etat_pont())
    try:
        while True:
            msg = json.loads(await ws.receive_text())
            if msg.get("type") == "appel":
                params = msg.get("params") or {}
                refus = motif_refus(msg.get("method"), params)
                if refus:
                    client.poster({"type": "reponse", "id": msg.get("id"), "error": {"message": refus}})
                else:
                    moteur.relayer(client, msg.get("id"), msg["method"], params)
            elif msg.get("type") == "reponse_demande":
                moteur.repondre(msg.get("id"), msg.get("result"))
    except (WebSocketDisconnect, ValueError, RuntimeError):
        pass
    finally:
        moteur.clients.discard(client)
        client.tache.cancel()


app.mount("/static", StaticFiles(directory=RACINE / "static"), name="static")


FICHIER_PID = RACINE / ("phases-chat.pid" if PORT == 8420 else f"phases-chat-{PORT}.pid")
INSTANCE = secrets.token_hex(32)
SOURCES = [Path(__file__), RACINE / "static" / "app.js", RACINE / "static" / "index.html", RACINE / "static" / "style.css"]


def dates_sources():
    return [p.stat().st_mtime_ns if p.is_file() else None for p in SOURCES]


DATES_LANCEMENT = dates_sources()


def cle_instance(instance):
    # Une copie du dossier ou un ancien fichier PID ne peuvent pas arrêter le serveur.
    return hashlib.sha256(f"{os.path.normcase(str(RACINE))}\0{PORT}\0{instance}".encode()).hexdigest()


@app.post("/api/instance/relancer")
async def instance_relancer(request: Request):
    if not secrets.compare_digest(request.headers.get("x-instance", ""), cle_instance(INSTANCE)):
        raise HTTPException(401, "Instance inconnue.")
    moteur_arrete = not SANS_MOTEUR and not moteur.initialisation and not moteur.vivant()
    remplacer = dates_sources() != DATES_LANCEMENT or moteur_arrete
    if remplacer:
        if _version["en_cours"] or moteur.initialisation or moteur.tours or moteur.demandes or moteur.attentes:
            raise HTTPException(409, "Attends la fin du travail en cours avant de relancer le chat.")
        if SERVEUR is None:
            raise HTTPException(409, "Redémarre le serveur depuis son lanceur.")
        SERVEUR.should_exit = True
    return {"pid": os.getpid(), "remplacer": remplacer}


def port_sans_reponse() -> bool:
    """Le port est refuse et personne n'y repond : il n'est pas pris par le chat, c'est
    Windows qui l'a reserve (Docker, WSL, Hyper-V le font au demarrage du PC)."""
    with socket.socket() as s:
        s.settimeout(2)
        return s.connect_ex((HOTE, PORT)) != 0


def message_port_reserve() -> str:
    return (f"Le chat ne peut pas démarrer : Windows a réservé le port {PORT} pour un autre usage "
            "(souvent Docker ou WSL, au démarrage du PC).\n\n"
            "La réparation réserve ce port au chat une fois pour toutes (fichier « Reserver-le-port.bat », "
            "dans le dossier du chat ; Windows demandera ton accord).\n\n"
            "Sinon, redémarre le PC : la réservation change à chaque démarrage.")


def alerter(texte: str, code="demarrage", reparer_port=False):
    """Fenetre de secours : le chat se lance sans fenetre noire, un arret au demarrage doit
    quand meme se voir. Pour le port, elle propose la reparation tout de suite."""
    noter_panne(code, texte.splitlines()[0], False)
    if sys.platform == "win32" and "--sans-navigateur" not in sys.argv:
        import ctypes
        outil = RACINE / "Reserver-le-port.bat"
        if reparer_port and outil.is_file():
            oui = ctypes.windll.user32.MessageBoxW(None, texte + "\n\nRéserver le port maintenant ?", "Phases-Chat", 0x34) == 6
            if oui:
                os.startfile(outil)
        else:
            ctypes.windll.user32.MessageBoxW(None, texte, "Phases-Chat", 0x30)


PORTS_SECOURS = (18420, 28420, 38420)  # eloignes les uns des autres : Windows reserve par blocs de 100
PORT_IMPOSE = reglage("PORT") is not None  # port impose (essais)
secours_configures = reglage("SECOURS")
if secours_configures:  # essais : ports de secours choisis
    PORTS_SECOURS = tuple(int(p) for p in secours_configures.split(","))
SECOURS_PERMIS = not PORT_IMPOSE or bool(secours_configures)


def changer_port(port: int):
    global PORT, FICHIER_PID
    PORT = port
    FICHIER_PID = RACINE / ("phases-chat.pid" if PORT == 8420 else f"phases-chat-{PORT}.pid")


def relancer_instance() -> bool | None:
    connexion = HTTPConnection(HOTE, PORT, timeout=2)
    try:
        marqueur = json.loads(FICHIER_PID.read_text(encoding="utf-8"))
        connexion.request("POST", "/api/instance/relancer", headers={"X-Instance": cle_instance(marqueur["instance"])})
        reponse = connexion.getresponse()
        if reponse.status == 409:
            raise RuntimeError("Le chat travaille encore. Réessaie après la fin de l'opération.")
        if reponse.status == 200:
            info = json.loads(reponse.read(1024))
            if info["pid"] == marqueur["pid"] and isinstance(info["remplacer"], bool):
                return info["remplacer"]
    except (OSError, ErreurHTTP, ValueError, KeyError, TypeError):
        pass
    finally:
        connexion.close()
    return None


def lancer():
    global SERVEUR
    with socket.socket() as sock:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            sock.bind((HOTE, PORT))
        except OSError:
            remplacer = relancer_instance()
            lie = False
            if remplacer is None and port_sans_reponse():
                # Refuse, et personne ne repond : Windows a reserve le port. Le chat demarre
                # sur un port de secours, ou rejoint le chat qui y tourne deja.
                prevu = PORT
                for secours in (PORTS_SECOURS if SECOURS_PERMIS else ()):
                    changer_port(secours)
                    try:
                        sock.bind((HOTE, PORT))
                        lie = True
                        noter_panne("port", f"Windows a réservé le port {prevu} : le chat a démarré sur le port de secours {PORT}.", True)
                        break
                    except OSError:
                        remplacer = relancer_instance()
                        if remplacer is not None:
                            break
                else:
                    changer_port(prevu)
                    raise RuntimeError(message_port_reserve())
            if not lie:
                if remplacer is None:
                    raise RuntimeError(f"Le port {PORT} est occupé. Choisis un autre PHASES_CHAT_PORT.")
                if not remplacer:
                    if "--sans-navigateur" not in sys.argv:
                        ouvrir_fenetre()
                        time.sleep(2)  # la nouvelle fenetre doit exister avant d'etre marquee
                        marquer_fenetre(15)
                    return
                for _ in range(100):
                    time.sleep(0.1)
                    try:
                        sock.bind((HOTE, PORT))
                        break
                    except OSError:
                        continue
                else:
                    raise RuntimeError("Le port est encore occupé après la demande de relance.")
        marqueur = json.dumps({"pid": os.getpid(), "instance": INSTANCE})
        FICHIER_PID.write_text(marqueur, encoding="utf-8")
        print(f"Phases-Chat : http://{HOTE}:{PORT}  (ferme la fenêtre du chat pour arrêter)")
        try:
            SERVEUR = uvicorn.Server(uvicorn.Config(app, host=HOTE, port=PORT, log_level="warning"))
            # Le lanceur garde le port réservé jusqu'au retrait de son propre marqueur.
            with sock.dup() as ecoute:
                SERVEUR.run(sockets=[ecoute])
        finally:
            try:
                if FICHIER_PID.read_text(encoding="utf-8") == marqueur:
                    FICHIER_PID.unlink()
            except FileNotFoundError:
                pass


if __name__ == "__main__":
    try:
        lancer()
    except RuntimeError as erreur:
        port_reserve = "a réservé le port" in str(erreur)
        alerter(str(erreur), "port" if port_reserve else "demarrage", reparer_port=port_reserve)
        sys.exit(1)
