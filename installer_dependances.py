"""Installe les dépendances du chat depuis PyPI, avec un secours DNS local au processus."""

import http.client
import ipaddress
import json
import os
import runpy
import socket
import sys
from contextlib import closing
from functools import lru_cache
from pathlib import Path


HOTES_PYPI = {"pypi.org", "files.pythonhosted.org"}
RESOLUTION_SYSTEME = socket.getaddrinfo


@lru_cache(maxsize=2)
def adresses_secours(hote):
    print(f"DNS Windows indisponible pour {hote}. Essai par DNS HTTPS…", flush=True)
    with closing(http.client.HTTPSConnection("1.1.1.1", timeout=5)) as connexion:
        connexion.request("GET", f"/dns-query?name={hote}&type=A",
                          headers={"Accept": "application/dns-json"})
        reponse = connexion.getresponse()
        if reponse.status != 200:
            raise OSError(f"Réponse HTTP {reponse.status} du résolveur DNS")
        resultat = json.load(reponse)

    adresses = [str(ipaddress.IPv4Address(entree["data"]))
                for entree in resultat.get("Answer", ()) if entree["type"] == 1]
    if resultat["Status"] != 0 or not adresses:
        raise OSError(f"Le résolveur DNS n’a renvoyé aucune adresse pour {hote}")
    return adresses


def resoudre(hote, port, family=0, type=0, proto=0, flags=0):
    try:
        return RESOLUTION_SYSTEME(hote, port, family, type, proto, flags)
    except socket.gaierror as erreur_dns:
        if hote not in HOTES_PYPI or family not in (socket.AF_UNSPEC, socket.AF_INET):
            raise
        try:
            adresses = adresses_secours(hote)
        except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError) as erreur:
            print(f"DNS de secours indisponible pour {hote} ({erreur}).", file=sys.stderr)
            raise erreur_dns from erreur

    # Seule l’adresse de connexion change. pip continue de vérifier le certificat du nom PyPI.
    return [info for adresse in adresses
            for info in RESOLUTION_SYSTEME(adresse, port, socket.AF_INET, type, proto,
                                           flags | socket.AI_NUMERICHOST)]


if __name__ == "__main__":
    os.environ["PIP_CONFIG_FILE"] = os.devnull
    socket.getaddrinfo = resoudre
    sys.argv = ["pip", "--isolated", "--disable-pip-version-check", "install",
                "--index-url", "https://pypi.org/simple/",
                "--retries", "1", "--timeout", "12", "-r",
                str(Path(__file__).with_name("requirements.txt"))]
    runpy.run_module("pip", run_name="__main__")
