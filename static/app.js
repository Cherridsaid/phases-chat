/* Phases-Chat : interface React sans compilation (React UMD + htm).
   La page parle au pont local (serveur.py), qui parle au moteur `codex app-server`. */
(() => {
  "use strict";
  const { useState, useEffect, useRef, useMemo, memo, useSyncExternalStore } = React;
  const html = htm.bind(React.createElement);
  const JETON = document.querySelector('meta[name="jeton"]').content;
  const VIDE = Object.freeze([]);

  // ------------------------------------------------------------------ reglages
  const CLE = "phases-chat:v1";
  function lireReglages() {
    try {
      const valeurs = localStorage.getItem(CLE) ?? localStorage.getItem("chat-codex:v1");
      return JSON.parse(valeurs) || {};
    } catch { return {}; }
  }
  const EFFORTS = { low: "Faible", medium: "Moyen", high: "Élevé", xhigh: "Extra", max: "Max", ultra: "Ultra" };
  const EFFORTS_DESC = {
    low: "Réponses rapides, raisonnement léger",
    medium: "Équilibre entre vitesse et profondeur, pour le quotidien",
    high: "Raisonnement plus poussé pour les problèmes complexes",
    xhigh: "Raisonnement très poussé pour les problèmes complexes",
    max: "Problèmes difficiles, quand la qualité compte plus que la vitesse · consommation élevée",
    ultra: "Travaux exigeants, avec plusieurs agents · consommation la plus élevée",
  };
  const AVANCES = ["max", "ultra"];
  const MODES = {
    auto: { nom: "Auto", court: "Auto", desc: "Codex avance seul ; un relecteur automatique valide les actions risquées.", approvalPolicy: "on-request", approvalsReviewer: "auto_review", bac: "workspace-write" },
    manuel: { nom: "Manuel", court: "Demander avant d'agir", desc: "Demande avant chaque modification ou commande.", approvalPolicy: "untrusted", approvalsReviewer: "user", bac: "read-only" },
    accepter: { nom: "Accepter les modifications", court: "Accepter les modifications", desc: "Modifie les fichiers du dossier sans demander ; demande pour le reste.", approvalPolicy: "on-request", approvalsReviewer: "user", bac: "workspace-write" },
    plan: { nom: "Plan", court: "Plan", desc: "Prépare un plan avant toute écriture.", approvalPolicy: "on-request", approvalsReviewer: "user", bac: "read-only" },
    ignorer: { nom: "Ignorer les permissions", court: "Ignorer les permissions", desc: "Codex peut exécuter des commandes et modifier les fichiers accessibles à ton compte Windows sans confirmation.", approvalPolicy: "never", approvalsReviewer: "user", bac: "danger-full-access" },
  };
  const BACS = { "read-only": { type: "readOnly" }, "workspace-write": { type: "workspaceWrite" }, "danger-full-access": { type: "dangerFullAccess" } };
  // Outil offert a Codex pour remplir l'encadre de fin de tour.
  // La liste des etapes affichee pendant le travail. Outil du chat, donc disponible quel
  // que soit le modele (l'outil de plan interne de Codex n'est pas toujours propose).
  const OUTIL_PLAN = {
    type: "function", name: "liste_etapes",
    description: "Affiche à l'utilisateur la liste des étapes du travail en cours. À appeler au début d'un travail de plus de deux actions, puis à chaque fois qu'une étape change d'état.",
    inputSchema: { type: "object", additionalProperties: false, required: ["etapes"], properties: {
      etapes: { type: "array", minItems: 1, maxItems: 12, description: "Toutes les étapes, dans l'ordre.", items: { type: "object", additionalProperties: false, required: ["texte", "etat"], properties: {
        texte: { type: "string", description: "Phrase courte, en français, sept mots au plus." },
        etat: { type: "string", enum: ["a_faire", "en_cours", "faite"] } } } } } },
  };
  const ETATS_PLAN = { a_faire: "pending", en_cours: "inProgress", faite: "completed" };
  const OUTIL_ETAPE = {
    type: "function", name: "prochaine_etape",
    description: "Affiche à l'utilisateur l'encadré de fin de tour : un récap court et, si une décision lui revient, une question avec des boutons de réponse.",
    inputSchema: { type: "object", additionalProperties: false, required: ["recap"], properties: {
      recap: { type: "string", description: "Deux ou trois phrases : ce qui est fait, ce qui reste ou n'est pas vérifié." },
      question: { type: "string", description: "Une seule décision à prendre, si elle revient à l'utilisateur." },
      boutons: { type: "array", maxItems: 3, items: { type: "string" }, description: "Réponses possibles, un à trois mots chacune." } } },
  };
  const CONSIGNE = "Tu travailles dans un chat local. Quand un tour a modifié des fichiers, lancé des commandes ou terminé un travail en plusieurs étapes, écris d'abord ta réponse complète, puis appelle une seule fois l'outil prochaine_etape (récap de deux ou trois phrases ; question et boutons seulement si une décision revient à l'utilisateur), puis termine sans rien ajouter. Pour une simple réponse ou une conversation, n'appelle pas cet outil. Pour tout travail de plus de deux actions, appelle d'abord l'outil liste_etapes avec toutes les étapes, puis rappelle-le à chaque changement : une seule étape en_cours à la fois, les étapes finies en faite. N'écris pas cette liste dans ton texte : l'outil l'affiche. Avant chaque groupe d'actions, écris une phrase courte qui dit ce que tu vas faire.";

  // ------------------------------------------------------------------ etat (magasin hors React)
  const gardeVide = () => ({ total: 0, bloques: 0, echecs: 0, details: VIDE });
  const sessionVide = () => ({ items: VIDE, enCours: null, plan: null, usage: null, garde: gardeVide(), prochaine: null, charge: false, dansMoteur: false, curseur: null, erreur: null, collab: "default" });
  let etat = {
    connexion: "connexion", erreurMoteur: null, // connexion | pret | coupe | arrete
    fils: VIDE, curseurFils: null, actif: null, diagnostic: null, installation: false, sessions: {}, demandes: VIDE, pieces: VIDE, modeles: VIDE, limites: null, mcp: {}, erreur: null,
    compte: undefined, compteRequis: false, connexionCompte: null, // undefined = pas encore lu
    reglages: { mode: "accepter", modele: null, effort: null, rapide: false, dossier: "", epingles: [], ...lireReglages() },
  };
  const abonnes = new Set();
  const sAbonner = (a) => (abonnes.add(a), () => abonnes.delete(a));
  function maj(f) { const n = f(etat); if (n !== etat) { etat = n; abonnes.forEach((a) => a()); } }
  const utiliser = (selecteur) => useSyncExternalStore(sAbonner, () => selecteur(etat));
  const majSession = (id, f) => maj((e) => ({ ...e, sessions: { ...e.sessions, [id]: f(e.sessions[id] || sessionVide()) } }));
  const signaler = (err) => maj((e) => ({ ...e, erreur: String((err && err.message) || err) }));
  function regler(morceau) {
    maj((e) => ({ ...e, reglages: { ...e.reglages, ...morceau } }));
    try { localStorage.setItem(CLE, JSON.stringify(etat.reglages)); } catch { /* stockage indisponible : on continue */ }
    garderReglages();
  }
  // Les reglages sont aussi gardes par le serveur : ils suivent le chat s'il change de port.
  let envoiReglages = 0;
  function garderReglages() {
    clearTimeout(envoiReglages);
    envoiReglages = setTimeout(() => api("/api/reglages-page", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(etat.reglages) }).catch(() => {}), 500);
  }
  // Etat de sante du chat (port de secours, moteur, pannes passees) et reparations en un clic.
  const lireDiagnostic = () => api("/api/diagnostic").then((d) => maj((e) => ({ ...e, diagnostic: d }))).catch(() => {});
  // Codex CLI absent : le chat propose de l'installer, et ne le fait qu'apres un oui.
  async function installerCodex() {
    if (!window.confirm("Installer Codex CLI maintenant ?\n\nC'est le programme officiel d'OpenAI que ce chat pilote. Windows le télécharge et l'installe (deux à trois minutes). Tu te connecteras ensuite avec ton compte ChatGPT ou une clé API.")) return;
    maj((e) => ({ ...e, installation: true, erreur: null }));
    try { await api("/api/installer-codex", { method: "POST" }); }
    catch (err) { signaler(err); }
    maj((e) => ({ ...e, installation: false }));
    lireDiagnostic();
  }
  async function reparer(quoi) {
    if (quoi === "codex") return installerCodex();
    try {
      const r = await api("/api/reparer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quoi }) });
      if (r.suite) signaler(r.suite);
    } catch (err) { signaler(err); }
    lireDiagnostic();
  }
  let reglagesRepris = false;
  async function reprendreReglages() {
    if (reglagesRepris) return; reglagesRepris = true;
    const gardes = await api("/api/reglages-page").catch(() => ({}));
    if (Object.keys(gardes).length) maj((e) => ({ ...e, reglages: { ...e.reglages, ...gardes } }));
    else garderReglages(); // premier lancement avec cette fonction : le serveur recoit ceux du navigateur
  }

  function poserElement(s, item) {
    // Recherche depuis la fin : l'element modifie est presque toujours recent.
    for (let i = s.items.length - 1; i >= 0; i--) {
      if (s.items[i].id === item.id) { const items = s.items.slice(); items[i] = { ...items[i], ...item }; return { ...s, items }; }
    }
    return { ...s, items: [...s.items, item] };
  }

  // Texte en flux : on accumule hors React et on ne redessine que 25 fois par seconde.
  const tampon = new Map(); let minuterie = 0; const SEP = "\u0000";
  function ajouterDelta(fil, itemId, champ, delta) {
    const c = fil + SEP + itemId + SEP + champ;
    tampon.set(c, (tampon.get(c) || "") + delta);
    if (!minuterie) minuterie = setTimeout(viderTampon, 40);
  }
  function oublierDeltas(fil, itemId) { const p = fil + SEP + itemId + SEP; for (const c of tampon.keys()) if (c.startsWith(p)) tampon.delete(c); }
  function viderTampon() {
    minuterie = 0; const lots = [...tampon]; tampon.clear(); if (!lots.length) return;
    maj((e) => {
      let sessions = e.sessions;
      for (const [c, texte] of lots) {
        const [fil, itemId, champ] = c.split(SEP); const s = sessions[fil]; if (!s) continue;
        const actuel = s.items.find((x) => x.id === itemId);
        sessions = { ...sessions, [fil]: poserElement(s, { id: itemId, type: actuel ? actuel.type : "agentMessage", [champ]: ((actuel && actuel[champ]) || "") + texte }) };
      }
      return { ...e, sessions };
    });
  }

  // ------------------------------------------------------------------ pont
  let ws = null, idAppel = 0; const enAttente = new Map();
  function connecter() {
    ws = new WebSocket(`ws://${location.host}/ws`);
    ws.onopen = () => ws.send(JSON.stringify({ jeton: JETON }));
    ws.onmessage = (ev) => recevoir(JSON.parse(ev.data));
    ws.onclose = (ev) => {
      enAttente.forEach((p) => p.reject(new Error("Connexion au chat coupée"))); enAttente.clear();
      if (ev.code === 1008) { location.reload(); return; } // serveur relance : nouveau jeton
      maj((e) => ({ ...e, connexion: "coupe" })); setTimeout(connecter, 2000);
    };
  }
  function appeler(method, params) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== 1) return reject(new Error("Pas de connexion au chat"));
      const id = ++idAppel; enAttente.set(id, { resolve, reject });
      ws.send(JSON.stringify({ type: "appel", id, method, params: params || {} }));
    });
  }
  function repondreDemande(id, result) {
    ws.send(JSON.stringify({ type: "reponse_demande", id, result }));
    maj((e) => ({ ...e, demandes: e.demandes.filter((d) => d.id !== id) }));
  }
  const api = (url, options) => fetch(url, { ...options, headers: { "X-Jeton": JETON, ...((options && options.headers) || {}) } })
    .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.detail || `Erreur ${r.status}`); return j; });

  function recevoir(msg) {
    if (msg.type === "notif") return notifier(msg.method, msg.params || {});
    if (msg.type === "reponse") {
      const p = enAttente.get(msg.id); if (!p) return; enAttente.delete(msg.id);
      return msg.error ? p.reject(new Error(msg.error.message || "Erreur du moteur")) : p.resolve(msg.result);
    }
    if (msg.type === "demande") return traiterDemande(msg);
    if (msg.type === "demande_resolue") return maj((e) => ({ ...e, demandes: e.demandes.filter((d) => d.id !== msg.id) }));
    if (msg.type === "moteur_arrete") {
      return maj((e) => ({ ...e, connexion: "arrete", erreurMoteur: msg.erreurs?.at(-1) || null }));
    }
    if (msg.type === "pret") {
      const connexion = msg.initialisation ? "connexion" : msg.vivant ? "pret" : "arrete";
      maj((e) => ({ ...e, connexion, erreurMoteur: connexion === "arrete" ? msg.erreurs?.at(-1) || null : null, demandes: VIDE }));
      if (msg.relance) { // le moteur est tombe puis a ete relance : il ne connait plus aucune session
        maj((e) => ({ ...e, sessions: Object.fromEntries(Object.entries(e.sessions).map(([id, s]) => [id, { ...s, dansMoteur: false }])) }));
        signaler("Le moteur Codex s'était arrêté : il a été relancé tout seul. Si un travail était en cours, renvoie ton message.");
      }
      (msg.demandes || []).forEach(traiterDemande);
      lireDiagnostic(); // meme moteur arrete : c'est lui qui dit si Codex CLI manque
      if (msg.vivant) lireCompte();
      if (msg.vivant) demarrage().then(() => { if (dejaConnecte) resynchroniser(); dejaConnecte = true; });
    }
  }
  // Apres une coupure, ce que le chat affiche peut etre en retard (un tour a pu finir
  // entre-temps) : les sessions sont relues, et « Travaille » ne reste que si le dernier
  // tour tourne encore.
  let dejaConnecte = false;
  function resynchroniser() {
    const actif = etat.actif;
    maj((e) => ({ ...e, sessions: Object.fromEntries(Object.entries(e.sessions).map(([id, s]) => [id, { ...s, charge: false, items: VIDE, curseur: null, enCours: null }])) }));
    if (actif) ouvrirFil(actif);
  }
  function traiterDemande(d) {
    const p = d.params || {};
    if (d.method === "item/tool/call") {
      if (p.tool === "prochaine_etape") {
        const a = p.arguments || {};
        majSession(p.threadId, (s) => ({ ...s, prochaine: { recap: a.recap || "", question: a.question || "", boutons: Array.isArray(a.boutons) ? a.boutons.slice(0, 3) : [] } }));
        return repondreDemande(d.id, { success: true, contentItems: [{ type: "inputText", text: "Encadré affiché à l'utilisateur. Termine ton tour sans rien ajouter." }] });
      }
      if (p.tool === "liste_etapes") {
        const etapes = (Array.isArray((p.arguments || {}).etapes) ? p.arguments.etapes : []).slice(0, 12).map((x) => ({ step: String((x && x.texte) || ""), status: ETATS_PLAN[x && x.etat] || "pending" })).filter((x) => x.step);
        majSession(p.threadId, (s) => ({ ...s, plan: { etapes, explication: "" } }));
        return repondreDemande(d.id, { success: true, contentItems: [{ type: "inputText", text: "Liste affichée. Continue le travail." }] });
      }
      return repondreDemande(d.id, { success: false, contentItems: [{ type: "inputText", text: "Outil inconnu de ce chat." }] });
    }
    maj((e) => (e.demandes.some((x) => x.id === d.id) ? e : { ...e, demandes: [...e.demandes, d] }));
  }

  let rafraichir = 0;
  const rafraichirFils = () => { clearTimeout(rafraichir); rafraichir = setTimeout(() => chargerFils().catch(() => {}), 400); };
  const NOTIFS = {
    "thread/started": (p) => maj((e) => ({ ...e, fils: [p.thread, ...e.fils.filter((f) => f.id !== p.thread.id)] })),
    "thread/name/updated": rafraichirFils,
    "turn/started": (p) => majSession(p.threadId, (s) => ({ ...s, enCours: p.turn.id, erreur: null, prochaine: null, plan: null, garde: gardeVide() })),
    // Chaque element retient son tour : c'est ce qui place les boutons sous la reponse.
    "item/started": (p) => { oublierDeltas(p.threadId, p.item.id); majSession(p.threadId, (s) => poserElement(s, { ...p.item, tour: p.turnId || s.enCours, debut: Date.now() })); },
    "item/completed": (p) => { oublierDeltas(p.threadId, p.item.id); majSession(p.threadId, (s) => poserElement(s, { ...p.item, fini: true, tour: p.turnId || s.enCours })); },
    "account/login/completed": (p) => {
      maj((e) => ({ ...e, connexionCompte: null }));
      if (!p.success && !annulees.delete(p.loginId)) signaler("La connexion n'a pas abouti" + (p.error ? " : " + p.error : "."));
      lireCompte();
    },
    "account/updated": () => { lireCompte(); appeler("account/rateLimits/read").then((r) => maj((e) => ({ ...e, limites: r.rateLimits }))).catch(() => {}); },
    "item/agentMessage/delta": (p) => ajouterDelta(p.threadId, p.itemId, "text", p.delta),
    "item/plan/delta": (p) => ajouterDelta(p.threadId, p.itemId, "text", p.delta),
    "item/commandExecution/outputDelta": (p) => ajouterDelta(p.threadId, p.itemId, "aggregatedOutput", p.delta),
    "item/reasoning/summaryTextDelta": (p) => ajouterDelta(p.threadId, p.itemId, "resume", p.delta),
    "turn/plan/updated": (p) => majSession(p.threadId, (s) => ({ ...s, plan: { etapes: p.plan || VIDE, explication: p.explanation || "" } })),
    "thread/tokenUsage/updated": (p) => majSession(p.threadId, (s) => ({ ...s, usage: p.tokenUsage })),
    "account/rateLimits/updated": (p) => maj((e) => ({ ...e, limites: p.rateLimits })),
    "turn/completed": (p) => {
      const t = p.turn || {};
      const fin = t.completedAt || Math.round(Date.now() / 1000);
      majSession(p.threadId, (s) => ({ ...s, enCours: null, items: s.items.map((i) => (i.tour === t.id && !i.quand ? { ...i, quand: fin } : i)), erreur: t.status === "failed" ? ((t.error && t.error.message) || "Le tour a échoué.") : s.erreur }));
      rafraichirFils();
    },
    "error": (p) => majSession(p.threadId, (s) => ({ ...s, erreur: ((p.error && p.error.message) || "Erreur du moteur") + (p.willRetry ? " (nouvel essai en cours)" : "") })),
    "hook/completed": (p) => {
      const r = p.run || {};
      majSession(p.threadId, (s) => {
        const g = { ...s.garde, total: s.garde.total + 1 };
        if (r.status === "blocked") g.bloques++;
        if (r.status === "failed") g.echecs++;
        if (r.status !== "completed") g.details = [...g.details, { evenement: r.eventName, statut: r.status, texte: (r.entries || []).map((x) => x.text).join(" ").slice(0, 500) }].slice(-40);
        return { ...s, garde: g };
      });
    },
    "mcpServer/startupStatus/updated": (p) => maj((e) => {
      const avant = e.mcp[p.name];
      return avant && avant.statut === p.status ? e : { ...e, mcp: { ...e.mcp, [p.name]: { statut: p.status, erreur: p.error || "" } } };
    }),
  };
  function notifier(methode, p) { const f = NOTIFS[methode]; if (f) f(p); }

  // ------------------------------------------------------------------ actions
  async function chargerFils() {
    const r = await appeler("thread/list", { limit: 80, sortKey: "updated_at" });
    const page = r.data || VIDE, ids = new Set(page.map((f) => f.id));
    // Les sessions plus anciennes deja affichees (« Afficher plus ») restent a la suite.
    maj((e) => (e.fils.length > 80
      ? { ...e, fils: [...page, ...e.fils.filter((f) => !ids.has(f.id))] }
      : { ...e, fils: page, curseurFils: r.nextCursor || null }));
  }
  async function chargerPlusDeFils() {
    const curseur = etat.curseurFils; if (!curseur) return;
    try {
      const r = await appeler("thread/list", { limit: 80, sortKey: "updated_at", cursor: curseur });
      maj((e) => ({ ...e, fils: [...e.fils, ...(r.data || VIDE).filter((n) => !e.fils.some((f) => f.id === n.id))], curseurFils: r.nextCursor || null }));
    } catch (err) { signaler(err); }
  }
  // ------------------------------------------------------------------ compte
  // La connexion est celle du moteur Codex : abonnement ChatGPT (page de connexion
  // officielle ouverte dans le navigateur) ou cle API. Le chat ne garde rien.
  async function lireCompte() {
    try { const r = await appeler("account/read", {}); maj((e) => ({ ...e, compte: r.account || null, compteRequis: !!r.requiresOpenaiAuth })); }
    catch { /* moteur sans cette fonction : la carte Compte reste discrete */ }
  }
  async function seConnecter(parametres) {
    try {
      const r = await appeler("account/login/start", parametres);
      if (r.authUrl) { maj((e) => ({ ...e, connexionCompte: { id: r.loginId, adresse: r.authUrl } })); window.open(r.authUrl, "_blank", "noopener"); }
      else await lireCompte();
    } catch (err) { signaler(err); }
  }
  const annulees = new Set(); // connexions annulees par l'utilisateur : leur echec n'est pas une erreur
  function annulerConnexion() {
    const c = etat.connexionCompte; if (!c) return;
    annulees.add(c.id);
    appeler("account/login/cancel", { loginId: c.id }).catch(() => {});
    maj((e) => ({ ...e, connexionCompte: null }));
  }
  function seDeconnecter() {
    if (!window.confirm("Déconnecter Codex de ce compte sur ce PC ? Il faudra se reconnecter pour l'utiliser, y compris dans le terminal.")) return;
    appeler("account/logout").then(lireCompte).catch(signaler);
  }
  // « Dupliquer a partir d'ici » : nouvelle session qui reprend l'echange jusqu'a ce tour inclus.
  async function dupliquer(fil, tour) {
    try {
      await assurerDansMoteur(fil);
      const r = await appeler("thread/fork", { threadId: fil, lastTurnId: tour, excludeTurns: true });
      const n = r.thread;
      maj((e) => ({ ...e, fils: [n, ...e.fils.filter((f) => f.id !== n.id)], sessions: { ...e.sessions, [n.id]: { ...sessionVide(), dansMoteur: true } } }));
      ouvrirFil(n.id);
    } catch (err) { signaler(err); }
  }
  async function demarrage() {
    try {
      await reprendreReglages();
      lireDiagnostic();
      const [modeles, , limites] = await Promise.all([appeler("model/list", {}), chargerFils(), appeler("account/rateLimits/read").catch(() => null)]);
      const liste = (modeles.data || []).filter((m) => !m.hidden).map((m) => ({
        id: m.id, nom: m.displayName || m.id, defaut: !!m.isDefault, effortDefaut: m.defaultReasoningEffort,
        efforts: (m.supportedReasoningEfforts || []).map((x) => (typeof x === "string" ? x : x.reasoningEffort)),
        rapide: (m.serviceTiers || []).some((t) => t.id === "priority"),
      }));
      maj((e) => ({ ...e, modeles: liste, limites: limites ? limites.rateLimits : e.limites }));
      const r = etat.reglages; const m = liste.find((x) => x.id === r.modele) || liste.find((x) => x.defaut) || liste[0];
      if (m) regler({ modele: m.id, effort: m.efforts.includes(r.effort) ? r.effort : (m.effortDefaut || m.efforts[0]) });
      // Dossier propose par defaut : le dernier utilise qui existe encore sur ce PC.
      const existe = (c) => api("/api/dossier?chemin=" + encodeURIComponent(c)).then((v) => v.existe).catch(() => false);
      if (!r.dossier || !(await existe(r.dossier))) {
        const connus = dossiersRecents(etat.fils);
        const verifs = await Promise.all(connus.map(existe));
        regler({ dossier: connus[verifs.indexOf(true)] || "" });
      }
      // Comme a la fermeture : la session du lien, sinon la derniere ouverte si elle existe encore.
      const retenue = /^#fil=([\w-]+)$/.exec(location.hash), dernier = etat.reglages.dernierFil;
      if (!etat.actif) { if (retenue) ouvrirFil(retenue[1]); else if (dernier && etat.fils.some((f) => f.id === dernier)) ouvrirFil(dernier); }
    } catch (err) { signaler(err); }
  }
  // Dossiers deja utilises, du plus recent au plus ancien. Les dossiers temporaires
  // (essais) ne sont jamais proposes : on ne travaille pas dedans par defaut.
  const dossiersRecents = (fils) => [...new Set(fils.map((f) => f.cwd).filter((c) => c && !/[\\/]Temp[\\/]/i.test(c)))].slice(0, 8);
  const tourVersItems = (tours) => tours.flatMap((t) => (t.items || []).map((i) => ({ ...i, fini: true, tour: t.id, quand: t.completedAt || null })));
  async function ouvrirFil(id) {
    maj((e) => ({ ...e, actif: id }));
    history.replaceState(null, "", id ? "#fil=" + id : "#"); // la session ouverte survit a un rechargement
    regler({ dernierFil: id || null }); // ... et a la fermeture de la fenetre
    if (!id || (etat.sessions[id] && etat.sessions[id].charge)) return;
    try {
      const r = await appeler("thread/turns/list", { threadId: id, limit: 20, itemsView: "full", sortDirection: "desc" });
      const tours = (r.data || []).slice().reverse(), dernier = tours[tours.length - 1], lus = tourVersItems(tours), vus = new Set(lus.map((i) => i.id));
      // Le dernier tour tourne encore (page rouverte ou reconnexion en plein travail) : « Travaille ».
      majSession(id, (s) => ({ ...s, charge: true, curseur: r.nextCursor || null, items: [...lus, ...s.items.filter((i) => !vus.has(i.id))], enCours: s.enCours || (dernier && dernier.status === "inProgress" ? dernier.id : null) }));
    } catch (err) { signaler(err); }
  }
  async function chargerPlusAncien(id) {
    const s = etat.sessions[id]; if (!s || !s.curseur) return;
    try {
      const r = await appeler("thread/turns/list", { threadId: id, limit: 20, itemsView: "full", sortDirection: "desc", cursor: s.curseur });
      majSession(id, (x) => ({ ...x, curseur: r.nextCursor || null, items: [...tourVersItems((r.data || []).slice().reverse()), ...x.items] }));
    } catch (err) { signaler(err); }
  }
  async function assurerDansMoteur(id) {
    if (etat.sessions[id] && etat.sessions[id].dansMoteur) return;
    await appeler("thread/resume", { threadId: id, excludeTurns: true });
    majSession(id, (s) => ({ ...s, dansMoteur: true }));
  }
  async function envoyer(texte, pieces) {
    const r = etat.reglages; const mode = MODES[r.mode] || MODES.accepter; let id = etat.actif;
    maj((e) => (e.erreur ? { ...e, erreur: null } : e)); // un nouvel envoi efface l'ancienne erreur
    try {
      if (!id) {
        const dossier = (r.dossier || "").trim();
        if (!dossier) throw new Error("Choisis d'abord le dossier de travail.");
        const v = await api("/api/dossier?chemin=" + encodeURIComponent(dossier));
        if (!v.existe) throw new Error("Ce dossier n'existe pas : " + dossier);
        const rep = await appeler("thread/start", { cwd: dossier, model: r.modele, approvalPolicy: mode.approvalPolicy, approvalsReviewer: mode.approvalsReviewer, sandbox: mode.bac, dynamicTools: [OUTIL_ETAPE, OUTIL_PLAN], developerInstructions: CONSIGNE });
        id = rep.thread.id; regler({ dernierFil: id });
        maj((e) => ({ ...e, actif: id, fils: [rep.thread, ...e.fils.filter((f) => f.id !== id)], sessions: { ...e.sessions, [id]: { ...sessionVide(), charge: true, dansMoteur: true } } }));
      } else await assurerDansMoteur(id);
      const s = etat.sessions[id];
      const de = (g) => pieces.filter((x) => x.genre === g), skills = de("skill"), autres = [...de("dossier"), ...de("fichier")];
      let t = texte;
      if (skills.length) t = `Utilise ${skills.length > 1 ? "les skills" : "le skill"} ${skills.map((x) => x.nom).join(", ")}.\n\n` + t;
      if (autres.length) t += "\n\nPièces jointes :\n" + autres.map((x) => `- ${x.genre} : ${x.chemin}`).join("\n");
      const entree = [...de("image").map((x) => ({ type: "localImage", path: x.chemin })), ...skills.map((x) => ({ type: "skill", name: x.nom, path: x.chemin })), { type: "text", text: t, text_elements: [] }];
      if (s.enCours) { await appeler("turn/steer", { threadId: id, expectedTurnId: s.enCours, input: entree }); return true; }
      const params = { threadId: id, input: entree, model: r.modele, effort: r.effort, serviceTier: r.rapide ? "priority" : "default", approvalPolicy: mode.approvalPolicy, approvalsReviewer: mode.approvalsReviewer, sandboxPolicy: BACS[mode.bac] };
      const collab = r.mode === "plan" ? "plan" : "default";
      // Le mode de collaboration n'est envoye que pour entrer en mode Plan ou en sortir.
      if (collab !== s.collab) params.collaborationMode = { mode: collab, settings: { model: r.modele, reasoning_effort: r.effort, developer_instructions: null } };
      await appeler("turn/start", params);
      majSession(id, (x) => ({ ...x, collab, erreur: null }));
      return true;
    } catch (err) { signaler(err); return false; }
  }
  function interrompre() {
    const s = etat.sessions[etat.actif];
    if (s && s.enCours) appeler("turn/interrupt", { threadId: etat.actif, turnId: s.enCours }).catch(signaler);
  }
  function renommer(fil) {
    const nom = window.prompt("Nouveau nom de la session", titreFil(fil));
    if (nom && nom.trim()) appeler("thread/name/set", { threadId: fil.id, name: nom.trim() }).then(chargerFils).catch(signaler);
  }
  function archiver(fil) {
    if (!window.confirm(`Archiver « ${titreFil(fil)} » ? La session reste récupérable dans Codex.`)) return;
    appeler("thread/archive", { threadId: fil.id }).then(() => maj((e) => ({ ...e, fils: e.fils.filter((f) => f.id !== fil.id), actif: e.actif === fil.id ? null : e.actif }))).catch(signaler);
  }
  const basculerEpingle = (id) => { const l = etat.reglages.epingles || []; regler({ epingles: l.includes(id) ? l.filter((x) => x !== id) : [...l, id] }); };

  // ------------------------------------------------------------------ outils d'affichage
  const titreFil = (f) => (f.name || f.preview || "Session sans titre").replace(/\s+/g, " ").slice(0, 80);
  const nomDossier = (c) => (c || "").replace(/[\\/]+$/, "").split(/[\\/]/).slice(-2).join("/");
  function compter(n) {
    if (n == null) return "–";
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(".", ",") + " M";
    if (n >= 1e3) return Math.round(n / 1e3) + " k";
    return String(n);
  }
  function quand(sec) {
    if (!sec) return ""; const d = Date.now() / 1000 - sec;
    if (d < 90) return "à l'instant"; if (d < 3600) return `il y a ${Math.round(d / 60)} min`;
    if (d < 86400) return `il y a ${Math.round(d / 3600)} h`; if (d < 172800) return "hier";
    return new Date(sec * 1000).toLocaleDateString("fr-BE", { day: "numeric", month: "short" });
  }
  const duree = (ms) => (ms == null ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1).replace(".", ",")} s`);
  const apercus = new Map(); // chemin d'image -> apercu local (images collees dans cette page)
  const cacheImages = new Map(); // chemin -> promesse d'adresse locale (ou null si ce n'est pas une image)
  function chargerImage(chemin) {
    if (!cacheImages.has(chemin)) cacheImages.set(chemin, fetch("/api/image/voir?chemin=" + encodeURIComponent(chemin), { headers: { "X-Jeton": JETON } })
      .then((r) => (r.ok ? r.blob().then((b) => URL.createObjectURL(b)) : null)).catch(() => null));
    return cacheImages.get(chemin);
  }
  const RE_IMAGE_PC = /[A-Za-z]:[\\/](?:[^\\/:*?"<>|\r\n`]+[\\/])*[^\\/:*?"<>|\r\n`]+?\.(?:png|jpe?g|webp|gif)(?![\w])/gi;
  const RE_IMAGE_WEB = /!\[[^\]\n]*\]\((https:\/\/[^\s)]+)\)/g;
  function imagesCitees(texte) {
    const pc = [...new Set(texte.match(RE_IMAGE_PC) || [])].slice(0, 8);
    const web = [...new Set([...texte.matchAll(RE_IMAGE_WEB)].map((m) => m[1]))].slice(0, 8);
    return pc.length || web.length ? { pc, web } : null;
  }
  const Icone = ({ n, c }) => html`<span className=${"material-symbols-outlined " + (c || "")} aria-hidden="true">${n}</span>`;

  function Agrandie({ src, fermer }) {
    useEffect(() => { const k = (ev) => ev.key === "Escape" && fermer(); document.addEventListener("keydown", k); return () => document.removeEventListener("keydown", k); }, [fermer]);
    return html`<div className="fixed inset-0 z-[70] bg-mainText/80 flex items-center justify-center p-6 cursor-zoom-out" onClick=${fermer}><img src=${src} alt="Image agrandie" className="max-w-full max-h-full rounded-custom shadow-2xl" /></div>`;
  }
  // Une image du PC (generee, jointe ou citee). N'affiche rien si le fichier n'est pas une image.
  const ImageLocale = memo(function ImageLocale({ chemin, src: distant, vignette }) {
    const [src, setSrc] = useState(distant || apercus.get(chemin) || null); const [grand, setGrand] = useState(false);
    useEffect(() => { let v = true; if (!src && chemin) chargerImage(chemin).then((u) => v && setSrc(u || "")); return () => { v = false; }; }, [chemin]);
    if (src === "") return null;
    if (!src) return html`<span className="inline-flex items-center gap-1.5 text-[11.5px] text-mutedText font-mono"><span className="w-3 h-3 rounded-full border-2 border-cobalt border-t-transparent animate-spin"></span>Image…</span>`;
    if (vignette) return html`<img src=${src} alt=${chemin} className="h-14 rounded" />`;
    return html`<figure className="inline-block max-w-full">
      <img src=${src} alt=${chemin || "Image"} loading="lazy" referrerPolicy="no-referrer" onClick=${() => setGrand(true)} className="max-h-[420px] max-w-full rounded-custom border border-borderSubtle cursor-zoom-in" />
      ${chemin ? html`<figcaption className="mt-1 text-[10.5px] font-mono text-mutedText truncate max-w-[520px]" title=${chemin}>${chemin}</figcaption>` : null}
      ${grand ? html`<${Agrandie} src=${src} fermer=${() => setGrand(false)} />` : null}
    </figure>`;
  });

  // ------------------------------------------------------------------ texte riche (sans innerHTML : rien d'executable ne passe)
  const RE_LIGNE = /(!\[[^\]\n]*\]\([^)\n]+\))|(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;
  const RE_CLOTURE = /^\s*```/, RE_TITRE = /^(#{1,4})\s+(.*)$/, RE_PUCE = /^\s*([-*•]|\d+[.)])\s+/, RE_TABLE = /^\s*\|.*\|\s*$/, RE_SEPAR = /^\s*\|[\s:|-]+\|\s*$/, RE_CITE = /^>\s?/;
  function enLigne(texte, cle) {
    const out = []; let dernier = 0, k = 0, m; RE_LIGNE.lastIndex = 0;
    while ((m = RE_LIGNE.exec(texte))) {
      if (m.index > dernier) out.push(texte.slice(dernier, m.index));
      const t = m[0], c = `${cle}-${k++}`;
      if (m[1]) { /* image : affichee sous le message */ }
      else if (m[2]) out.push(html`<code key=${c}>${t.slice(1, -1)}</code>`);
      else if (m[3]) out.push(html`<strong key=${c}>${t.slice(2, -2)}</strong>`);
      else if (m[4]) out.push(html`<em key=${c}>${t.slice(1, -1)}</em>`);
      else { const i = t.indexOf("]("); out.push(html`<a key=${c} href=${t.slice(i + 2, -1)} target="_blank" rel="noopener noreferrer">${t.slice(1, i)}</a>`); }
      dernier = m.index + t.length;
    }
    if (dernier < texte.length) out.push(texte.slice(dernier));
    return out;
  }
  function decouper(texte) {
    const l = texte.replace(/\r/g, "").split("\n"), out = []; let i = 0;
    const special = (x) => RE_CLOTURE.test(x) || RE_TITRE.test(x) || RE_PUCE.test(x) || RE_TABLE.test(x) || RE_CITE.test(x);
    while (i < l.length) {
      const x = l[i]; let m;
      if (RE_CLOTURE.test(x)) { const c = []; i++; while (i < l.length && !RE_CLOTURE.test(l[i])) c.push(l[i++]); i++; out.push({ t: "code", v: c.join("\n") }); }
      else if ((m = RE_TITRE.exec(x))) { out.push({ t: "h", n: m[1].length, v: m[2] }); i++; }
      else if (RE_PUCE.test(x)) { const v = [], ord = /^\s*\d/.test(x); while (i < l.length && RE_PUCE.test(l[i])) v.push(l[i++].replace(RE_PUCE, "")); out.push({ t: "liste", ord, v }); }
      else if (RE_TABLE.test(x)) { const v = []; while (i < l.length && RE_TABLE.test(l[i])) { if (!RE_SEPAR.test(l[i])) v.push(l[i].trim().slice(1, -1).split("|").map((c) => c.trim())); i++; } out.push({ t: "table", v }); }
      else if (RE_CITE.test(x)) { const v = []; while (i < l.length && RE_CITE.test(l[i])) v.push(l[i++].replace(RE_CITE, "")); out.push({ t: "cite", v: v.join(" ") }); }
      else if (!x.trim()) i++;
      else { const v = [x]; i++; while (i < l.length && l[i].trim() && !special(l[i])) v.push(l[i++]); out.push({ t: "p", v: v.join("\n") }); }
    }
    return out;
  }
  // ponytail: mini-markdown maison (titres, listes, code, tableaux, liens) ; vendoriser marked + DOMPurify si tout CommonMark devient necessaire.
  const Riche = memo(function Riche({ texte, note }) {
    const blocs = useMemo(() => decouper(texte || ""), [texte]);
    return html`<div className=${"md" + (note ? " note" : "")}>${blocs.map((b, i) => {
      if (b.t === "code") return html`<pre key=${i}>${b.v}</pre>`;
      if (b.t === "h") return React.createElement("h" + Math.min(b.n + 1, 4), { key: i }, enLigne(b.v, i));
      if (b.t === "liste") return React.createElement(b.ord ? "ol" : "ul", { key: i }, b.v.map((x, k) => html`<li key=${k}>${enLigne(x, i + "-" + k)}</li>`));
      if (b.t === "table") return html`<div key=${i} className="tableau"><table><tbody>${b.v.map((r, k) => html`<tr key=${k}>${r.map((c, j) => React.createElement(k === 0 ? "th" : "td", { key: j }, enLigne(c, `${i}-${k}-${j}`)))}</tr>`)}</tbody></table></div>`;
      if (b.t === "cite") return html`<blockquote key=${i}>${enLigne(b.v, i)}</blockquote>`;
      return html`<p key=${i} style=${{ whiteSpace: "pre-wrap" }}>${enLigne(b.v, i)}</p>`;
    })}</div>`;
  });

  // ------------------------------------------------------------------ elements de conversation
  function Ligne({ icone, couleur, titre, detail, droite, children, ouvertParDefaut }) {
    const [ouvert, setOuvert] = useState(!!ouvertParDefaut);
    const depliable = !!children;
    return html`<div className="border border-borderSubtle rounded-custom bg-app overflow-hidden">
      <button type="button" disabled=${!depliable} onClick=${() => setOuvert(!ouvert)} className=${"w-full flex items-center justify-between gap-3 px-3 py-2 text-left " + (depliable ? "hover:bg-[#f0f0eb] cursor-pointer" : "cursor-default")}>
        <span className="flex items-center gap-2.5 min-w-0">
          ${icone === "tourne" ? html`<span className="w-3.5 h-3.5 rounded-full border-2 border-cobalt border-t-transparent animate-spin flex-shrink-0"></span>` : html`<${Icone} n=${icone} c=${"text-[16px] flex-shrink-0 " + (couleur || "text-mutedText")} />`}
          <span className="text-[12.5px] font-medium text-gray-800 flex-shrink-0">${titre}</span>
          ${detail ? html`<span className="font-mono text-[11.5px] text-mutedText truncate">${detail}</span>` : null}
        </span>
        <span className="flex items-center gap-2 text-mutedText flex-shrink-0 text-[11px] font-mono">${droite}${depliable ? html`<${Icone} n=${ouvert ? "expand_more" : "chevron_right"} c="text-[16px]" />` : null}</span>
      </button>
      ${depliable && ouvert ? html`<div className="border-t border-borderSubtle bg-surface px-3 py-2.5">${children}</div>` : null}
    </div>`;
  }
  const etatIcone = (statut) => (statut === "inProgress" ? ["tourne", ""] : statut === "completed" ? ["check_circle", "text-emerald-600"] : statut === "declined" ? ["block", "text-amberWarn"] : ["error", "text-rose-600"]);
  function Diff({ texte }) {
    return html`<div className="sortie">${(texte || "").split("\n").map((l, i) => html`<span key=${i} className=${l.startsWith("+") && !l.startsWith("+++") ? "plus" : l.startsWith("-") && !l.startsWith("---") ? "moins" : "block"}>${l || " "}</span>`)}</div>`;
  }
  const texteCourt = (v, n) => { const s = typeof v === "string" ? v : JSON.stringify(v, null, 2); return s && s.length > n ? s.slice(0, n) + "\n… (coupé)" : s; };

  const Element = memo(function Element({ it }) {
    if (it.type === "userMessage") {
      const contenu = it.content || [];
      return html`<div className="element flex justify-end apparait"><div className="max-w-[620px] bg-[#f0f0eb] border border-borderSubtle/60 px-4 py-3 rounded-custom rounded-tr-none text-[13.5px] leading-relaxed space-y-2">
        ${contenu.map((c, i) => c.type === "text" ? html`<p key=${i} className="whitespace-pre-wrap break-words">${c.text}</p>`
          : c.type === "localImage" ? html`<div key=${i}><${ImageLocale} chemin=${c.path} /></div>`
          : c.type === "image" && /^https:/.test(c.url || "") ? html`<div key=${i}><${ImageLocale} src=${c.url} /></div>`
          : c.type === "skill" ? html`<span key=${i} className="inline-flex items-center gap-1 text-[11.5px] font-mono text-cobalt"><${Icone} n="bolt" c="text-[14px]" />/${c.name}</span>`
          : null)}
      </div></div>`;
    }
    if (it.type === "agentMessage") {
      if (!it.text) return null;
      const img = it.fini ? imagesCitees(it.text) : null; // une fois le message complet seulement
      return html`<div className="element max-w-[780px] space-y-2.5"><${Riche} texte=${it.text} note=${it.phase === "commentary"} />
        ${img ? html`<div className="flex flex-wrap gap-3">${img.pc.map((c) => html`<${ImageLocale} key=${c} chemin=${c} />`)}${img.web.map((u) => html`<${ImageLocale} key=${u} src=${u} />`)}</div>` : null}</div>`;
    }
    if (it.type === "reasoning") {
      const resume = it.resume || (it.summary || []).join("\n\n");
      if (!resume) return null;
      return html`<div className="element max-w-[780px]"><${Ligne} icone="psychology" titre="Réflexion" detail=${resume.replace(/\s+/g, " ").slice(0, 90)}><${Riche} texte=${resume} note=${true} /><//></div>`;
    }
    if (it.type === "commandExecution") {
      const [ic, coul] = etatIcone(it.status);
      const commande = ((it.commandActions && it.commandActions[0] && it.commandActions[0].command) || it.command || "");
      return html`<div className="element max-w-[780px]"><${Ligne} icone=${ic} couleur=${coul} titre=${it.status === "inProgress" ? "Commande en cours" : it.status === "declined" ? "Commande refusée" : it.status === "failed" ? "Commande en échec" : "Commande exécutée"} detail=${commande.replace(/\s+/g, " ")} droite=${duree(it.durationMs)}>
        <div className="sortie text-gray-700"><span className="block text-mainText font-medium mb-1.5">${commande}</span>${texteCourt(it.aggregatedOutput || "(aucune sortie)", 6000)}</div>
      <//></div>`;
    }
    if (it.type === "fileChange") {
      return html`<div className="element max-w-[780px] space-y-2">${(it.changes || []).map((c, i) => {
        const genre = (c.kind && c.kind.type) || c.kind;
        return html`<${Ligne} key=${i} icone=${it.status === "declined" ? "block" : "edit_document"} couleur=${it.status === "declined" ? "text-amberWarn" : "text-cobalt"} titre=${genre === "add" ? "Fichier créé" : genre === "delete" ? "Fichier supprimé" : it.status === "declined" ? "Modification refusée" : "Fichier modifié"} detail=${c.path}>${c.diff ? html`<${Diff} texte=${c.diff} />` : null}<//>`;
      })}</div>`;
    }
    if (it.type === "mcpToolCall") {
      const [ic, coul] = etatIcone(it.status); const memoire = it.server === "mempalace";
      const sortie = it.error ? it.error.message : it.result && it.result.content ? it.result.content.map((c) => c.text || "").join("\n") : "";
      return html`<div className="element max-w-[780px]"><${Ligne} icone=${memoire && it.status === "completed" ? "database" : ic} couleur=${memoire && it.status === "completed" ? "text-cobalt" : coul} titre=${memoire ? "Mémoire MemPalace" : "Outil " + it.server} detail=${it.tool} droite=${duree(it.durationMs)}>
        <div className="sortie text-gray-700"><span className="block text-mainText mb-1.5">${texteCourt(it.arguments, 800)}</span>${texteCourt(sortie, 4000)}</div>
      <//></div>`;
    }
    if (it.type === "hookPrompt") {
      const texte = (it.fragments || []).map((f) => f.text).join("\n");
      return html`<div className="element max-w-[780px]"><${Ligne} icone="shield" couleur="text-amberWarn" titre="Garde-fou" detail=${texte.replace(/\s+/g, " ").slice(0, 100)}><p className="text-[12px] text-gray-700 whitespace-pre-wrap">${texte}</p><//></div>`;
    }
    if (it.type === "plan") return html`<div className="element max-w-[780px] border border-cobalt/20 bg-cobalt-light/40 rounded-custom p-4"><div className="flex items-center gap-2 text-cobalt mb-2"><${Icone} n="map" c="text-[16px]" /><span className="font-heading font-semibold text-[12px] uppercase tracking-wide">Plan proposé</span></div><${Riche} texte=${it.text || ""} /></div>`;
    if (it.type === "webSearch") return html`<div className="element max-w-[780px]"><${Ligne} icone="travel_explore" titre="Recherche web" detail=${it.query} /></div>`;
    if (it.type === "contextCompaction") return html`<div className="element flex items-center gap-3 text-[11px] font-mono text-mutedText"><span className="h-px flex-1 bg-borderSubtle"></span>Contexte résumé pour gagner de la place<span className="h-px flex-1 bg-borderSubtle"></span></div>`;
    if (it.type === "imageGeneration") {
      const chemin = typeof it.savedPath === "string" ? it.savedPath : null;
      return html`<div className="element max-w-[780px] space-y-1.5">
        ${chemin ? html`<${ImageLocale} chemin=${chemin} />` : it.failure ? html`<${Ligne} icone="error" couleur="text-rose-600" titre="Image non créée" detail=${typeof it.failure === "string" ? it.failure : (it.failure.message || "")} />` : html`<${Ligne} icone="tourne" titre="Image en cours de création" />`}
        ${it.revisedPrompt ? html`<p className="text-[11.5px] text-mutedText italic">${it.revisedPrompt}</p>` : null}</div>`;
    }
    if (it.type === "imageView") return html`<div className="element max-w-[780px]"><${ImageLocale} chemin=${it.path} /></div>`;
    if (it.type === "dynamicToolCall") return null; // outils du chat (encadré de fin, liste des étapes) : affichés ailleurs
    if (it.type === "collabAgentToolCall" || it.type === "subAgentActivity") return html`<div className="element max-w-[780px]"><${Ligne} icone="group_work" titre="Sous-agent" detail=${it.tool || it.prompt || ""} /></div>`;
    return null;
  });

  // ------------------------------------------------------------------ actions regroupees
  // Les actions techniques de Codex (commandes, fichiers, outils, garde-fous, reflexion)
  // ne s'empilent plus case par case : une suite d'actions tient en UNE ligne, qu'on
  // deplie si on veut le detail. Pendant le travail, la ligne dit ce qui est en cours.
  const ACTIONS_GROUPEES = new Set(["commandExecution", "fileChange", "mcpToolCall", "webSearch", "reasoning", "hookPrompt", "collabAgentToolCall", "subAgentActivity"]);
  const sansAffichage = (it) => (it.type === "agentMessage" && !it.text) || it.type === "dynamicToolCall" || (it.type === "reasoning" && !(it.resume || (it.summary || []).length));
  const pluriel = (n, un, plusieurs) => (n > 1 ? n + " " + plusieurs : "1 " + un);
  function resumeActions(items) {
    const c = { commandes: 0, echecs: 0, crees: 0, modifies: 0, supprimes: 0, recherches: 0, gardes: 0, agents: 0 }, outils = new Set();
    for (const it of items) {
      if (it.type === "commandExecution") { c.commandes++; if (it.status === "failed" || it.status === "declined") c.echecs++; }
      else if (it.type === "fileChange") for (const ch of it.changes || []) { const g = (ch.kind && ch.kind.type) || ch.kind; if (g === "add") c.crees++; else if (g === "delete") c.supprimes++; else c.modifies++; }
      else if (it.type === "mcpToolCall") { outils.add(it.server === "mempalace" ? "MemPalace" : it.server); if (it.status === "failed") c.echecs++; }
      else if (it.type === "webSearch") c.recherches++;
      else if (it.type === "hookPrompt") c.gardes++;
      else if (it.type === "collabAgentToolCall" || it.type === "subAgentActivity") c.agents++;
    }
    const morceaux = [];
    if (c.commandes) morceaux.push(pluriel(c.commandes, "commande exécutée", "commandes exécutées"));
    if (c.crees) morceaux.push(pluriel(c.crees, "fichier créé", "fichiers créés"));
    if (c.modifies) morceaux.push(pluriel(c.modifies, "fichier modifié", "fichiers modifiés"));
    if (c.supprimes) morceaux.push(pluriel(c.supprimes, "fichier supprimé", "fichiers supprimés"));
    if (outils.size) morceaux.push([...outils].join(", ") + (outils.size > 1 ? " utilisés" : " utilisé"));
    if (c.recherches) morceaux.push(pluriel(c.recherches, "recherche web", "recherches web"));
    if (c.agents) morceaux.push(pluriel(c.agents, "sous-agent", "sous-agents"));
    return { texte: morceaux.join(", ") || (c.gardes ? "" : "Réflexion"), echecs: c.echecs, gardes: c.gardes };
  }
  // Ce que fait Codex, dit en clair. Le moteur indique pour chaque commande s'il s'agit
  // d'une lecture, d'un listage ou d'une recherche ; le reste est montre tel quel, abrege.
  const nomDe = (chemin) => String(chemin || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "le dossier courant";
  const abrege = (texte, n) => { const t = String(texte || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
  function decrire(it) {
    if (!it) return "Codex travaille";
    if (it.type === "commandExecution") {
      const a = (it.commandActions || [])[0] || {};
      if (a.type === "read") return "Lire " + (a.name || nomDe(a.path));
      if (a.type === "listFiles") return "Lister " + nomDe(a.path);
      if (a.type === "search") return "Chercher " + (a.query ? "« " + abrege(a.query, 40) + " »" : "") + (a.path ? " dans " + nomDe(a.path) : "");
      // Le moteur ne classe pas toujours la commande : quelques formes courantes sont reconnues ici.
      const commande = String(a.command || it.command || "").trim(), dernierMot = nomDe((commande.match(/['"]([^'"]+)['"]\s*$/) || commande.match(/(\S+)\s*$/) || [])[1]);
      if (/^(get-content|gc|cat|type)\s/i.test(commande) && !/[|;]/.test(commande)) return "Lire " + dernierMot;
      if (/^(get-childitem|gci|ls|dir)(\s|$)/i.test(commande) && !/[;]/.test(commande)) return "Lister le dossier";
      if (/^(rg|grep|select-string|sls)\s/i.test(commande) && !/[;]/.test(commande)) return "Chercher dans les fichiers";
      if (/^start-sleep\b/i.test(commande)) return "Attendre";
      return "Exécuter : " + abrege(commande, 70);
    }
    if (it.type === "fileChange") {
      const c = (it.changes || [])[0] || {}, g = (c.kind && c.kind.type) || c.kind;
      return (g === "add" ? "Créer " : g === "delete" ? "Supprimer " : "Modifier ") + nomDe(c.path) + ((it.changes || []).length > 1 ? " et " + ((it.changes || []).length - 1) + " autre(s)" : "");
    }
    if (it.type === "mcpToolCall") {
      const q = it.arguments && typeof it.arguments.query === "string" ? " : « " + abrege(it.arguments.query, 40) + " »" : "";
      if (it.server === "mempalace") return (/search|query|status|list|get/.test(it.tool || "") ? "Chercher dans la mémoire MemPalace" : "Enregistrer dans la mémoire MemPalace") + q;
      return "Utiliser " + it.server + " · " + it.tool;
    }
    if (it.type === "webSearch") return "Chercher sur le web" + (it.query ? " : « " + abrege(it.query, 50) + " »" : "");
    if (it.type === "reasoning") return "Réfléchir";
    if (it.type === "hookPrompt") return "Tenir compte d'un garde-fou";
    return "Codex travaille";
  }
  function Chrono({ depuis }) {
    const [, tic] = useState(0);
    useEffect(() => { const t = setInterval(() => tic((n) => n + 1), 1000); return () => clearInterval(t); }, []);
    return depuis ? html`<span className="font-mono text-[11.5px]">${Math.max(0, Math.round((Date.now() - depuis) / 1000))} s</span>` : null;
  }
  function Groupe({ items, vivant }) {
    const [ouvert, setOuvert] = useState(false);
    const r = resumeActions(items), dernier = items[items.length - 1];
    return html`<div className="element max-w-[780px]">
      <button type="button" onClick=${() => setOuvert(!ouvert)} title=${ouvert ? "Replier le détail" : "Voir le détail des actions"} className="flex items-center gap-2 text-[12.5px] text-mutedText hover:text-mainText transition-colors text-left">
        ${vivant ? html`<span className="flex items-center gap-[3px] flex-shrink-0" aria-hidden="true">${[0, 1, 2].map((i) => html`<span key=${i} className="w-[5px] h-[5px] rounded-full bg-amberWarn animate-pulse" style=${{ animationDelay: i * 0.25 + "s" }}></span>`)}</span>` : null}
        <span className=${vivant ? "text-gray-700" : ""}>${vivant ? decrire(dernier) : r.texte}</span>
        ${vivant ? html`<${Chrono} depuis=${dernier && dernier.debut} />` : null}
        ${r.echecs ? html`<span className="text-rose-600">· ${pluriel(r.echecs, "échec", "échecs")}</span>` : null}
        ${r.gardes ? html`<span className="text-amberWarn">${vivant || r.texte || r.echecs ? "· " : ""}${pluriel(r.gardes, "garde-fou", "garde-fous")}</span>` : null}
        <${Icone} n=${ouvert ? "expand_more" : "chevron_right"} c="text-[16px] flex-shrink-0" />
      </button>
      ${ouvert ? html`<div className="mt-2 pl-3 border-l-2 border-borderSubtle space-y-2">${items.map((it) => html`<${Element} key=${it.id} it=${it} />`)}</div>` : null}
    </div>`;
  }

  // ------------------------------------------------------------------ demandes du moteur (autorisations, questions)
  const LIBELLES = { accept: "Autoriser", acceptForSession: "Autoriser pour la session", decline: "Refuser", cancel: "Refuser et arrêter" };
  function Demande({ d }) {
    const p = d.params || {}; const [saisie, setSaisie] = useState({});
    const bouton = (texte, resultat, principal) => html`<button key=${texte} type="button" onClick=${() => repondreDemande(d.id, resultat)} className=${"px-3.5 py-1.5 text-[12.5px] font-medium rounded-custom transition-colors " + (principal ? "bg-mainText hover:bg-black text-white" : "bg-surface hover:bg-app text-gray-700 border border-borderSubtle")}>${texte}</button>`;
    let titre = "Codex attend ta réponse", corps = null, boutons = null;
    if (d.method === "item/commandExecution/requestApproval") {
      titre = "Codex veut lancer une commande";
      corps = html`<div className="space-y-1.5">${p.reason ? html`<p className="text-[13px] text-gray-700">${p.reason}</p>` : null}<div className="sortie bg-app border border-borderSubtle rounded p-2 text-gray-800">${(p.commandActions && p.commandActions[0] && p.commandActions[0].command) || p.command}</div><p className="text-[11px] font-mono text-mutedText truncate">${p.cwd}</p></div>`;
      const dec = p.availableDecisions || ["accept", "decline"];
      boutons = dec.map((x, i) => typeof x === "string" ? bouton(LIBELLES[x] || x, { decision: x }, i === 0) : x.acceptWithExecpolicyAmendment ? bouton("Toujours autoriser cette commande", { decision: x }, false) : null);
    } else if (d.method === "item/fileChange/requestApproval") {
      titre = "Codex veut modifier des fichiers";
      corps = p.reason ? html`<p className="text-[13px] text-gray-700">${p.reason}</p>` : html`<p className="text-[13px] text-gray-700">Le détail est affiché juste au-dessus, dans la conversation.</p>`;
      boutons = ["accept", "acceptForSession", "decline", "cancel"].map((x, i) => bouton(LIBELLES[x], { decision: x }, i === 0));
    } else if (d.method === "item/permissions/requestApproval") {
      titre = "Codex demande des droits supplémentaires";
      corps = html`<div className="space-y-1.5">${p.reason ? html`<p className="text-[13px] text-gray-700">${p.reason}</p>` : null}<div className="sortie bg-app border border-borderSubtle rounded p-2">${texteCourt(p.permissions, 1500)}</div></div>`;
      boutons = [bouton("Accorder pour ce tour", { permissions: p.permissions || {}, scope: "turn" }, true), bouton("Refuser", { permissions: {}, scope: "turn" }, false)];
    } else if (d.method === "mcpServer/elicitation/request") {
      const meta = p._meta || {};
      titre = meta.tool_name ? `Autoriser l'outil ${meta.tool_name} (${p.serverName}) ?` : `Le serveur ${p.serverName} demande une confirmation`;
      corps = html`<div className="space-y-1.5">${(meta.tool_params_display || []).length ? html`<div className="sortie bg-app border border-borderSubtle rounded p-2">${meta.tool_params_display.map((x) => `${x.display_name || x.name} : ${typeof x.value === "string" ? x.value : JSON.stringify(x.value)}`).join("\n")}</div>` : html`<p className="text-[13px] text-gray-700">${p.message}</p>`}</div>`;
      boutons = [bouton("Autoriser", { action: "accept", content: null }, true),
        (meta.persist || []).includes("session") ? bouton("Autoriser pour la session", { action: "accept", content: null, _meta: { persist: "session" } }, false) : null,
        bouton("Refuser", { action: "decline", content: null }, false)];
    } else if (d.method === "item/tool/requestUserInput") {
      const questions = p.questions || []; titre = "Codex te pose une question";
      const seule = questions.length === 1 && !questions[0].isOther;
      corps = html`<div className="space-y-3">${questions.map((q) => html`<div key=${q.id} className="space-y-1.5">
        <p className="text-[13.5px] font-semibold text-mainText">${q.question}</p>
        <div className="flex flex-wrap gap-2">${(q.options || []).map((o) => html`<button key=${o.label} type="button" title=${o.description} onClick=${() => seule ? repondreDemande(d.id, { answers: { [q.id]: { answers: [o.label] } } }) : setSaisie({ ...saisie, [q.id]: o.label })} className=${"px-3 py-1.5 text-[12.5px] rounded-custom border transition-colors " + (saisie[q.id] === o.label ? "bg-cobalt text-white border-cobalt" : "bg-surface hover:bg-app text-gray-800 border-borderSubtle")}>${o.label}</button>`)}</div>
        ${q.isOther || !(q.options || []).length ? html`<input type=${q.isSecret ? "password" : "text"} placeholder="Ta réponse" value=${saisie[q.id] || ""} onChange=${(ev) => setSaisie({ ...saisie, [q.id]: ev.target.value })} className="w-full bg-app border border-borderSubtle rounded px-2.5 py-1.5 text-[12.5px] outline-none focus:border-cobalt" />` : null}
      </div>`)}</div>`;
      boutons = seule ? null : [bouton("Envoyer", { answers: Object.fromEntries(questions.map((q) => [q.id, { answers: saisie[q.id] ? [saisie[q.id]] : [] }])) }, true)];
    } else {
      corps = html`<div className="sortie bg-app border border-borderSubtle rounded p-2">${d.method + "\n" + texteCourt(p, 1500)}</div>`;
      boutons = [bouton("Autoriser", { decision: "accept" }, true), bouton("Refuser", { decision: "decline" }, false)];
    }
    return html`<div className="border border-amberWarn/40 bg-amber-50/60 rounded-custom p-4 space-y-3 apparait">
      <div className="flex items-center gap-2 text-amberWarn"><${Icone} n="front_hand" c="text-[16px]" /><span className="font-heading font-bold text-[11px] uppercase tracking-wide">${titre}</span></div>
      ${corps}${boutons ? html`<div className="flex flex-wrap items-center gap-2 pt-0.5">${boutons}</div>` : null}
    </div>`;
  }

  // ------------------------------------------------------------------ colonne de gauche
  const FilLigne = memo(function FilLigne({ fil, actif, enCours, attend, epingle }) {
    return html`<div onClick=${() => ouvrirFil(fil.id)} title=${fil.cwd} className=${"group flex items-center gap-2.5 px-2.5 py-2 rounded-custom text-[13px] cursor-pointer transition-colors " + (actif ? "bg-cobalt-light text-cobalt border border-cobalt/20 font-medium" : "text-gray-700 hover:bg-gray-100/80 border border-transparent")}>
      <${Icone} n="code" c=${"text-[16px] flex-shrink-0 " + (actif ? "text-cobalt" : "text-mutedText")} />
      <span className="truncate flex-1">${titreFil(fil)}</span>
      ${attend ? html`<span className="w-1.5 h-1.5 rounded-full bg-amberWarn flex-shrink-0" title="Attend ta réponse"></span>` : enCours ? html`<span className="w-3 h-3 rounded-full border-2 border-cobalt border-t-transparent animate-spin flex-shrink-0"></span>` : null}
      <span className="hidden group-hover:flex items-center gap-0.5 flex-shrink-0 text-mutedText">
        <button type="button" title=${epingle ? "Désépingler" : "Épingler"} onClick=${(ev) => { ev.stopPropagation(); basculerEpingle(fil.id); }} className="p-0.5 rounded hover:bg-white hover:text-mainText"><${Icone} n="push_pin" c="text-[14px]" /></button>
        <button type="button" title="Renommer" onClick=${(ev) => { ev.stopPropagation(); renommer(fil); }} className="p-0.5 rounded hover:bg-white hover:text-mainText"><${Icone} n="edit" c="text-[14px]" /></button>
        <button type="button" title="Archiver" onClick=${(ev) => { ev.stopPropagation(); archiver(fil); }} className="p-0.5 rounded hover:bg-white hover:text-mainText"><${Icone} n="inventory_2" c="text-[14px]" /></button>
      </span>
    </div>`;
  });
  function Barre() {
    const fils = utiliser((e) => e.fils), actif = utiliser((e) => e.actif), sessions = utiliser((e) => e.sessions), demandes = utiliser((e) => e.demandes);
    const epingles = utiliser((e) => e.reglages.epingles) || VIDE, dossier = utiliser((e) => e.reglages.dossier), curseurFils = utiliser((e) => e.curseurFils);
    const [filtre, setFiltre] = useState("");
    const f = filtre.trim().toLowerCase();
    const visibles = f ? fils.filter((x) => (titreFil(x) + " " + (x.cwd || "")).toLowerCase().includes(f)) : fils;
    const haut = visibles.filter((x) => epingles.includes(x.id)), bas = visibles.filter((x) => !epingles.includes(x.id));
    const filActif = fils.find((x) => x.id === actif);
    const ligne = (x) => html`<${FilLigne} key=${x.id} fil=${x} actif=${x.id === actif} enCours=${!!(sessions[x.id] && sessions[x.id].enCours)} attend=${demandes.some((d) => d.params && d.params.threadId === x.id)} epingle=${epingles.includes(x.id)} />`;
    return html`<aside className="w-[260px] flex-shrink-0 bg-surface border-r border-borderSubtle flex flex-col select-none">
      <div className="p-3.5 flex flex-col gap-3.5">
        <div className="flex items-center gap-2.5 px-1.5 pt-1">
          <img src="/static/chat-local.png" alt="" className="w-6 h-6 rounded" />
          <span className="min-w-0">
            <span className="block font-heading font-bold text-[15px] tracking-tight leading-tight">Phases-Chat</span>
            <span className="block text-[10.5px] text-mutedText leading-tight" title="Projet libre et indépendant, fait pour aider. Il n'est ni réalisé, ni approuvé par OpenAI.">tes consignes dans une fenêtre<br />Projet libre · non réalisé par OpenAI</span>
          </span>
        </div>
        <button type="button" onClick=${() => ouvrirFil(null)} className="w-full flex items-center gap-2 px-3 py-2 bg-cobalt hover:bg-cobalt-hover text-white text-[13px] font-medium rounded-custom transition-colors"><${Icone} n="add" c="text-[17px]" />Nouvelle session</button>
        <label className="flex items-center gap-2 px-3 py-2 bg-app text-mutedText text-[13px] rounded-custom border border-borderSubtle/60 focus-within:border-cobalt">
          <${Icone} n="search" c="text-[17px]" />
          <input value=${filtre} onChange=${(ev) => setFiltre(ev.target.value)} placeholder="Rechercher" className="bg-transparent outline-none w-full text-mainText placeholder-mutedText" />
        </label>
      </div>
      <div className="flex-1 overflow-y-auto px-3.5 pb-3 space-y-3">
        ${haut.length ? html`<div><div className="flex items-center justify-between px-2 py-1.5"><span className="text-[11px] font-semibold text-mutedText tracking-wider uppercase">Épinglés</span><span className="text-[11px] font-mono text-gray-400">${haut.length}</span></div><div className="flex flex-col gap-0.5">${haut.map(ligne)}</div></div>` : null}
        <div><div className="flex items-center justify-between px-2 py-1.5"><span className="text-[11px] font-semibold text-mutedText tracking-wider uppercase">Sessions</span><span className="text-[11px] font-mono text-gray-400">${bas.length}</span></div>
          <div className="flex flex-col gap-0.5">${bas.length ? bas.map(ligne) : html`<p className="px-2 py-3 text-[12px] text-mutedText">${f ? "Aucune session ne correspond." : "Aucune session pour l'instant."}</p>`}</div>
          ${curseurFils ? html`<button type="button" onClick=${chargerPlusDeFils} className="w-full mt-1.5 py-1.5 text-[12px] text-cobalt hover:bg-cobalt-light rounded-custom transition-colors">Afficher plus de sessions</button>` : null}</div>
      </div>
      <div className="p-3 border-t border-borderSubtle">
        <div className="flex items-center gap-2 px-2.5 py-2 rounded-custom bg-app border border-borderSubtle/80 min-w-0" title=${(filActif && filActif.cwd) || dossier}>
          <${Icone} n="folder" c="text-amberWarn text-[17px] flex-shrink-0" />
          <span className="text-[12px] font-mono text-gray-800 truncate">${nomDossier((filActif && filActif.cwd) || dossier) || "Aucun dossier"}</span>
        </div>
        <${MenuCompte} />
      </div>
    </aside>`;
  }

  // ------------------------------------------------------------------ menus de la zone de saisie
  function Menu({ ouvert, fermer, children, largeur }) {
    const ref = useRef(null);
    useEffect(() => {
      if (!ouvert) return undefined;
      const dehors = (ev) => { if (ref.current && !ref.current.parentNode.contains(ev.target)) fermer(); };
      const echap = (ev) => { if (ev.key === "Escape") fermer(); };
      document.addEventListener("mousedown", dehors); document.addEventListener("keydown", echap);
      return () => { document.removeEventListener("mousedown", dehors); document.removeEventListener("keydown", echap); };
    }, [ouvert, fermer]);
    return ouvert ? html`<div ref=${ref} className=${"absolute bottom-full mb-2 left-0 bg-surface rounded-custom border border-borderSubtle shadow-xl p-1.5 z-50 text-[12px] space-y-0.5 apparait " + (largeur || "w-[310px]")}>${children}</div>` : null;
  }
  // Bouton de compte, en bas a gauche : les pages du compte s'ouvrent chez ChatGPT ou
  // OpenAI dans le navigateur ; les raccourcis et la deconnexion restent dans le chat.
  const LIENS_COMPTE = [
    ["data_usage", "Utilisation", "https://chatgpt.com/codex/settings/usage"],
    ["settings", "Paramètres", "https://chatgpt.com/#settings"],
    ["checklist", "Voir tous les forfaits", "https://chatgpt.com/pricing"],
    ["key", "Obtenir des clés API", "https://platform.openai.com/api-keys"],
    ["help", "Obtenir de l'aide", "https://help.openai.com/"],
    ["article", "Nouveautés de Codex", "https://developers.openai.com/codex/changelog"],
  ];
  const RACCOURCIS = [["Entrée", "Envoyer le message"], ["Maj + Entrée", "Aller à la ligne"], ["Échap", "Fermer un menu"], ["Ctrl + R", "Recharger le chat"], ["Windows + H", "Dictée de Windows"]];
  function MenuCompte() {
    const compte = utiliser((e) => e.compte);
    const [ouvert, setOuvert] = useState(false), [raccourcis, setRaccourcis] = useState(false), [sante, setSante] = useState(false);
    const diag = utiliser((e) => e.diagnostic);
    const fermer = () => { setOuvert(false); setRaccourcis(false); setSante(false); };
    const formule = compte && compte.planType && compte.planType !== "unknown" ? compte.planType : "";
    const nom = !compte ? "Non connecté" : compte.type === "chatgpt" ? "ChatGPT" : compte.type === "apiKey" ? "Clé API" : compte.type;
    const ligne = (icone, texte, action, externe, rouge) => html`<button key=${texte} type="button" onClick=${action} className=${"w-full text-left px-2.5 py-1.5 rounded-custom flex items-center gap-2.5 hover:bg-app " + (rouge ? "text-rose-600" : "text-mainText")}><${Icone} n=${icone} c="text-[16px] text-mutedText flex-shrink-0" /><span className="flex-1 truncate">${texte}</span>${externe ? html`<${Icone} n="open_in_new" c="text-[13px] text-mutedText" />` : null}</button>`;
    return html`<div className="relative mt-2">
      <${Menu} ouvert=${ouvert} fermer=${fermer} largeur="w-[250px]">
        ${compte && compte.email ? html`<div className="px-2.5 py-1.5 text-[11px] font-mono text-mutedText truncate border-b border-borderSubtle/60 mb-1" title=${compte.email}>${compte.email}</div>` : null}
        ${sante ? html`<div className="px-2.5 py-1 space-y-1.5 text-[12px]">
            <div className="flex justify-between gap-3"><span className="text-gray-700">Port</span><span className="font-mono text-[11px]">${diag ? diag.port + (diag.secours ? " (secours)" : "") : "…"}</span></div>
            <div className="flex justify-between gap-3"><span className="text-gray-700">Moteur Codex</span><span className=${diag && diag.moteur ? "text-emerald-700" : "text-rose-600"}>${diag ? (diag.moteur ? "en marche" : "arrêté") : "…"}</span></div>
            <div className="border-t border-borderSubtle/60 pt-1.5 text-mutedText text-[11px] uppercase tracking-wide">Pannes récentes</div>
            <div className="max-h-[220px] overflow-y-auto space-y-1.5">${diag && diag.pannes.length ? diag.pannes.map((p, i) => html`<div key=${i} className="leading-snug"><div className="font-mono text-[10.5px] text-mutedText">${p.quand} · <span className=${p.repare ? "text-emerald-700" : "text-rose-600"}>${p.repare ? "réparé" : "à voir"}</span></div><div className="text-gray-700">${p.texte}</div></div>`) : html`<div className="text-mutedText">Aucune panne enregistrée.</div>`}</div>
            <button type="button" onClick=${() => setSante(false)} className="text-[11.5px] text-mutedText hover:text-mainText pt-1">Retour</button></div>`
          : raccourcis ? html`<div className="px-2.5 py-1 space-y-1.5">${RACCOURCIS.map(([touche, effet]) => html`<div key=${touche} className="flex items-center justify-between gap-3"><span className="text-gray-700">${effet}</span><span className="font-mono text-[11px] text-mutedText bg-app border border-borderSubtle rounded px-1.5 py-0.5 flex-shrink-0">${touche}</span></div>`)}
            <button type="button" onClick=${() => setRaccourcis(false)} className="text-[11.5px] text-mutedText hover:text-mainText pt-1">Retour</button></div>`
          : html`${LIENS_COMPTE.slice(0, 2).map(([icone, texte, adresse]) => ligne(icone, texte, () => { window.open(adresse, "_blank", "noopener"); fermer(); }, true))}
            ${ligne("keyboard", "Raccourcis clavier", () => setRaccourcis(true))}
            ${ligne("troubleshoot", "Diagnostic", () => { lireDiagnostic(); setSante(true); })}
            <div className="border-t border-borderSubtle/60 my-1"></div>
            ${LIENS_COMPTE.slice(2).map(([icone, texte, adresse]) => ligne(icone, texte, () => { window.open(adresse, "_blank", "noopener"); fermer(); }, true))}
            ${compte ? html`<div className="border-t border-borderSubtle/60 my-1"></div>${ligne("logout", "Se déconnecter", () => { fermer(); seDeconnecter(); }, false, true)}` : null}`}
      <//>
      <button type="button" onClick=${() => (ouvert ? fermer() : setOuvert(true))} className=${"w-full flex items-center gap-2.5 px-2 py-1.5 rounded-custom text-left transition-colors " + (ouvert ? "bg-app" : "hover:bg-app")}>
        <span className=${"w-6 h-6 rounded-full flex items-center justify-center text-white text-[11px] font-semibold flex-shrink-0 " + (compte ? "bg-emerald-600" : "bg-gray-400")}>${compte && compte.email ? compte.email[0].toUpperCase() : "?"}</span>
        <span className="min-w-0 flex-1 text-[12.5px] truncate">${nom}${formule ? html`<span className="text-mutedText"> · ${formule}</span>` : null}</span>
        <${Icone} n=${ouvert ? "expand_less" : "expand_more"} c="text-[16px] text-mutedText flex-shrink-0" />
      </button>
    </div>`;
  }
  function ChoixMode() {
    const mode = utiliser((e) => e.reglages.mode); const [ouvert, setOuvert] = useState(false);
    const m = MODES[mode] || MODES.accepter, danger = mode === "ignorer";
    return html`<div className="relative">
      <${Menu} ouvert=${ouvert} fermer=${() => setOuvert(false)}>
        <div className="px-2.5 py-1.5 text-[10.5px] font-semibold text-mutedText uppercase tracking-wider border-b border-borderSubtle/60 mb-1 flex items-center justify-between"><span>Mode d'autorisation</span><${Icone} n="security" c="text-[14px]" /></div>
        ${Object.entries(MODES).map(([cle, x]) => html`<button key=${cle} type="button" onClick=${() => { regler({ mode: cle }); setOuvert(false); }} className=${"w-full text-left px-2.5 py-2 rounded-custom flex items-start justify-between gap-2 transition-colors " + (cle === mode ? "bg-cobalt-light" : "hover:bg-app")}>
          <span><span className=${"block font-medium " + (cle === mode ? "text-cobalt" : cle === "ignorer" ? "text-amberWarn" : "text-mainText")}>${x.nom}</span><span className="block text-[11px] text-mutedText leading-tight mt-0.5">${x.desc}</span></span>
          ${cle === mode ? html`<${Icone} n="check" c="text-cobalt text-[16px] mt-0.5" />` : null}
        </button>`)}
      <//>
      <button type="button" onClick=${() => setOuvert(!ouvert)} className=${"inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom text-[11.5px] font-medium border transition-colors " + (danger ? "bg-amber-50 text-amberWarn border-amberWarn/40" : "bg-app hover:bg-[#efefe9] text-gray-700 border-borderSubtle")}>
        <${Icone} n=${danger ? "warning" : "shield"} c="text-[14px]" /><span>${m.court}</span><${Icone} n=${ouvert ? "expand_less" : "expand_more"} c="text-[14px]" />
      </button>
    </div>`;
  }
  function ChoixDossier() {
    const actif = utiliser((e) => e.actif), fils = utiliser((e) => e.fils), dossier = utiliser((e) => e.reglages.dossier);
    const [ouvert, setOuvert] = useState(false);
    const fil = fils.find((f) => f.id === actif), courant = (fil && fil.cwd) || dossier;
    const recents = useMemo(() => dossiersRecents(fils), [fils]);
    // Une session Codex garde son dossier : en choisir un autre prepare une nouvelle session.
    const prendre = (c) => { setOuvert(false); if (!c) return; regler({ dossier: c }); if (actif && c !== courant) ouvrirFil(null); };
    const parcourir = () => { setOuvert(false); api("/api/choisir", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ genre: "dossier" }) }).then((r) => prendre(r.chemins[0])).catch(signaler); };
    return html`<div className="relative">
      <${Menu} ouvert=${ouvert} fermer=${() => setOuvert(false)} largeur="w-[340px]">
        <div className="px-2.5 py-1.5 text-[10.5px] font-semibold text-mutedText uppercase tracking-wider">Dossier de travail</div>
        <div className="max-h-[250px] overflow-y-auto">${recents.map((c) => html`<button key=${c} type="button" title=${c} onClick=${() => prendre(c)} className=${"w-full text-left px-2.5 py-1.5 rounded-custom flex items-center justify-between gap-2 " + (c === courant ? "bg-cobalt-light text-cobalt font-medium" : "hover:bg-app text-mainText")}><span className="min-w-0"><span className="block truncate">${nomDossier(c)}</span><span className="block text-[10.5px] font-mono text-mutedText truncate">${c}</span></span>${c === courant ? html`<${Icone} n="check" c="text-[16px] flex-shrink-0" />` : null}</button>`)}</div>
        <button type="button" onClick=${parcourir} className="w-full text-left px-2.5 py-2 rounded-custom flex items-center gap-2 hover:bg-app text-mainText border-t border-borderSubtle/60 mt-1"><${Icone} n="folder_open" c="text-[16px] text-amberWarn" />Ouvrir un dossier…</button>
        ${actif ? html`<p className="px-2.5 pt-1.5 pb-1 text-[11px] text-mutedText leading-snug border-t border-borderSubtle/60">Cette session reste dans son dossier. En choisir un autre ouvre une nouvelle session.</p>` : null}
      <//>
      <button type="button" title=${courant || "Choisir le dossier où Codex travaille"} onClick=${() => setOuvert(!ouvert)} className=${"inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom text-[11.5px] font-medium border transition-colors max-w-[230px] " + (courant ? "bg-app hover:bg-[#efefe9] text-gray-700 border-borderSubtle" : "bg-amber-50 text-amberWarn border-amberWarn/40")}>
        <${Icone} n="folder" c="text-[14px] text-amberWarn flex-shrink-0" /><span className="truncate">${nomDossier(courant) || "Choisir un dossier"}</span><${Icone} n=${ouvert ? "expand_less" : "expand_more"} c="text-[14px] flex-shrink-0" />
      </button>
    </div>`;
  }
  function ChoixModele() {
    const modeles = utiliser((e) => e.modeles), r = utiliser((e) => e.reglages); const [ouvert, setOuvert] = useState(false);
    const m = modeles.find((x) => x.id === r.modele);
    const choisir = (x) => regler({ modele: x.id, effort: x.efforts.includes(r.effort) ? r.effort : (x.effortDefaut || x.efforts[0]), rapide: r.rapide && x.rapide });
    // Les niveaux d'effort, avec ce qu'ils changent ; Max et Ultra a part, car ils consomment plus.
    const niveaux = (m && m.efforts) || VIDE;
    const ligneEffort = (x) => html`<button key=${x} type="button" aria-pressed=${x === r.effort} onClick=${() => regler({ effort: x })} className=${"w-full text-left px-2.5 py-1.5 rounded-custom flex items-start justify-between gap-2 " + (x === r.effort ? "bg-cobalt-light" : "hover:bg-app")}>
      <span><span className=${"block font-medium " + (x === r.effort ? "text-cobalt" : "text-mainText")}>${EFFORTS[x] || x}${m && x === m.effortDefaut ? html`<span className="font-normal text-mutedText"> (par défaut)</span>` : null}</span><span className="block text-[11px] text-mutedText leading-tight mt-0.5">${EFFORTS_DESC[x] || ""}</span></span>
      ${x === r.effort ? html`<${Icone} n="check" c="text-cobalt text-[16px] mt-0.5 flex-shrink-0" />` : null}</button>`;
    return html`<div className="relative">
      <${Menu} ouvert=${ouvert} fermer=${() => setOuvert(false)} largeur="w-[350px] max-h-[65vh] overflow-y-auto">
        <div className="px-2.5 py-1.5 text-[10.5px] font-semibold text-mutedText uppercase tracking-wider">Modèle</div>
        <div className="max-h-[150px] overflow-y-auto">${modeles.map((x) => html`<button key=${x.id} type="button" onClick=${() => choisir(x)} className=${"w-full text-left px-2.5 py-1.5 rounded-custom flex items-center justify-between " + (x.id === r.modele ? "bg-cobalt-light text-cobalt font-medium" : "hover:bg-app text-mainText")}><span>${x.nom}</span>${x.id === r.modele ? html`<${Icone} n="check" c="text-[16px]" />` : null}</button>`)}</div>
        <div className="px-2.5 pt-2 pb-1.5 text-[10.5px] font-semibold text-mutedText uppercase tracking-wider border-t border-borderSubtle/60 mt-1">Effort</div>
        ${niveaux.filter((x) => !AVANCES.includes(x)).map(ligneEffort)}
        ${niveaux.some((x) => AVANCES.includes(x)) ? html`<div className="px-2.5 pt-2 pb-1 mt-1 border-t border-borderSubtle/60"><span className="block text-[10.5px] font-semibold text-mutedText uppercase tracking-wider">Raisonnement avancé</span><span className="flex items-center gap-1 text-[11px] text-amberWarn mt-0.5"><${Icone} n="warning" c="text-[13px]" />Consomme le quota plus vite</span></div>` : null}
        ${niveaux.filter((x) => AVANCES.includes(x)).map(ligneEffort)}
        ${m && m.rapide ? html`<label className="flex items-center justify-between px-2.5 py-2 border-t border-borderSubtle/60 mt-1 cursor-pointer"><span><span className="block font-medium text-mainText">Mode rapide</span><span className="block text-[11px] text-mutedText">Plus vite, consomme davantage.</span></span><input type="checkbox" checked=${!!r.rapide} onChange=${(ev) => regler({ rapide: ev.target.checked })} className="w-4 h-4 accent-[#2447d8]" /></label>` : null}
      <//>
      <button type="button" onClick=${() => setOuvert(!ouvert)} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-custom bg-app hover:bg-[#efefe9] text-gray-700 text-[11.5px] font-mono border border-borderSubtle transition-colors">
        <span className=${"w-2 h-2 rounded-full " + (r.rapide ? "bg-amber-500" : "bg-emerald-500")}></span>
        <span className="font-medium">${m ? m.nom : "Modèle"} · ${EFFORTS[r.effort] || r.effort || "–"}${r.rapide ? " · Rapide" : ""}</span><${Icone} n=${ouvert ? "expand_less" : "expand_more"} c="text-[14px] text-mutedText" />
      </button>
    </div>`;
  }

  // ------------------------------------------------------------------ pieces jointes (fichiers, photos, dossiers, skills)
  const EXT_IMAGE = /\.(png|jpe?g|gif|webp)$/i;
  const nomCourt = (c) => (c || "").split(/[\\/]/).pop();
  function ajouterPieces(liste) { maj((e) => ({ ...e, pieces: [...e.pieces, ...liste.filter((p) => !e.pieces.some((x) => x.chemin === p.chemin))] })); }
  const retirerPiece = (chemin) => maj((e) => ({ ...e, pieces: e.pieces.filter((p) => p.chemin !== chemin) }));
  async function joindre(fichiers) {
    for (const f of fichiers) {
      try {
        if (f.type.startsWith("image/")) {
          const r = await api("/api/image", { method: "POST", body: f });
          apercus.set(r.chemin, URL.createObjectURL(f));
          ajouterPieces([{ genre: "image", chemin: r.chemin, nom: f.name }]);
        } else {
          const r = await api("/api/fichier", { method: "POST", body: f, headers: { "X-Nom": encodeURIComponent(f.name) } });
          ajouterPieces([{ genre: "fichier", chemin: r.chemin, nom: r.nom }]);
        }
      } catch (err) { signaler(err); }
    }
  }
  function deposer(dt) {
    // A lire tout de suite : apres le depot, le navigateur oublie ces informations.
    const aDossier = [...(dt.items || [])].some((i) => { const e = i.webkitGetAsEntry && i.webkitGetAsEntry(); return e && e.isDirectory; });
    const fichiers = [...dt.files].filter((f) => f.type || f.size > 0);
    if (aDossier) signaler("Un dossier glissé ne donne pas son emplacement au chat (limite du navigateur). Clique sur + puis « Ajouter un dossier ».");
    joindre(aDossier ? fichiers.filter((f) => f.type) : fichiers);
  }
  async function choisir(genre) {
    try {
      const r = await api("/api/choisir", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ genre }) });
      ajouterPieces(r.chemins.map((c) => ({ genre: genre === "dossier" ? "dossier" : EXT_IMAGE.test(c) ? "image" : "fichier", chemin: c, nom: nomCourt(c) })));
    } catch (err) { signaler(err); }
  }
  let skillsConnus = null;
  async function chargerSkills() {
    if (skillsConnus) return skillsConnus;
    const fil = etat.fils.find((f) => f.id === etat.actif); const cwd = (fil && fil.cwd) || etat.reglages.dossier;
    const r = await appeler("skills/list", cwd ? { cwds: [cwd] } : {});
    const vus = new Set();
    skillsConnus = (r.data || []).flatMap((d) => d.skills || []).filter((s) => s.enabled !== false && !vus.has(s.name) && vus.add(s.name))
      .map((s) => ({ nom: s.name, chemin: s.path, desc: s.shortDescription || s.description || "" })).sort((a, b) => a.nom.localeCompare(b.nom));
    return skillsConnus;
  }
  function ChoixSkills({ fermer }) {
    const [liste, setListe] = useState(null); const [q, setQ] = useState("");
    useEffect(() => { chargerSkills().then(setListe).catch((err) => { signaler(err); setListe(VIDE); }); }, []);
    const f = q.trim().toLowerCase();
    const vus = liste ? (f ? liste.filter((s) => (s.nom + " " + s.desc).toLowerCase().includes(f)) : liste).slice(0, 60) : VIDE;
    return html`<div>
      <label className="flex items-center gap-2 px-2.5 py-1.5 border-b border-borderSubtle/60 mb-1"><${Icone} n="search" c="text-[15px] text-mutedText" /><input autoFocus value=${q} onChange=${(ev) => setQ(ev.target.value)} placeholder="Chercher un skill" className="w-full bg-transparent outline-none text-[12.5px]" /></label>
      <div className="max-h-[280px] overflow-y-auto">${!liste ? html`<p className="px-2.5 py-2 text-mutedText font-mono text-[11px]">Lecture des skills de Codex…</p>` : vus.length ? vus.map((s) => html`<button key=${s.nom} type="button" onClick=${() => { ajouterPieces([{ genre: "skill", chemin: s.chemin, nom: s.nom }]); fermer(); }} className="w-full text-left px-2.5 py-1.5 rounded-custom hover:bg-app"><span className="block font-mono text-[12px] text-mainText">/${s.nom}</span><span className="block text-[11px] text-mutedText truncate">${s.desc}</span></button>`) : html`<p className="px-2.5 py-2 text-mutedText text-[12px]">Aucun skill ne correspond.</p>`}</div>
    </div>`;
  }
  function MenuPlus() {
    const [ouvert, setOuvert] = useState(false); const [skills, setSkills] = useState(false);
    const fermer = () => { setOuvert(false); setSkills(false); };
    const entree = (icone, texte, action, detail) => html`<button type="button" onClick=${action} className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-custom hover:bg-app text-left text-[12.5px] text-mainText"><${Icone} n=${icone} c="text-[17px] text-mutedText" /><span className="flex-1">${texte}</span>${detail ? html`<span className="text-[11px] font-mono text-mutedText">${detail}</span>` : null}</button>`;
    return html`<div className="relative flex-shrink-0">
      <${Menu} ouvert=${ouvert} fermer=${fermer} largeur=${skills ? "w-[340px]" : "w-[290px]"}>
        ${skills ? html`<${ChoixSkills} fermer=${fermer} />` : html`<div>
          ${entree("attach_file", "Ajouter des fichiers ou des photos", () => { fermer(); choisir("fichiers"); })}
          ${entree("folder", "Ajouter un dossier", () => { fermer(); choisir("dossier"); })}
          ${entree("bolt", "Skills de Codex", () => setSkills(true), "/")}
          <p className="px-2.5 pt-1.5 pb-1 text-[11px] text-mutedText border-t border-borderSubtle/60 mt-1">Tu peux aussi glisser des fichiers et des photos dans la fenêtre, ou coller une capture.</p>
        </div>`}
      <//>
      <button type="button" title="Ajouter des fichiers, des photos, un dossier ou un skill" onClick=${() => (ouvert ? fermer() : setOuvert(true))} className=${"w-7 h-7 rounded flex items-center justify-center transition-colors " + (ouvert ? "bg-app text-mainText" : "text-mutedText hover:text-mainText hover:bg-app")}><${Icone} n="add" c="text-[19px]" /></button>
    </div>`;
  }
  const ICONES_PIECE = { fichier: "description", dossier: "folder", skill: "bolt" };
  function Pieces() {
    const pieces = utiliser((e) => e.pieces);
    if (!pieces.length) return null;
    return html`<div className="flex flex-wrap gap-2 px-1 pb-2">${pieces.map((p) => html`<span key=${p.chemin} title=${p.chemin} className=${"relative inline-flex items-center gap-1.5 rounded border border-borderSubtle bg-app " + (p.genre === "image" ? "p-0.5" : "pl-2 pr-6 py-1 text-[11.5px] font-mono text-gray-800")}>
      ${p.genre === "image" ? html`<${ImageLocale} chemin=${p.chemin} vignette=${true} />` : html`<${Icone} n=${ICONES_PIECE[p.genre]} c=${"text-[15px] " + (p.genre === "dossier" ? "text-amberWarn" : p.genre === "skill" ? "text-cobalt" : "text-mutedText")} /><span className="max-w-[200px] truncate">${p.genre === "skill" ? "/" + p.nom : p.nom}</span>`}
      <button type="button" title="Retirer" onClick=${() => retirerPiece(p.chemin)} className=${"w-4 h-4 rounded-full bg-mainText text-white flex items-center justify-center absolute " + (p.genre === "image" ? "-top-1.5 -right-1.5" : "right-1 top-1/2 -translate-y-1/2")}><${Icone} n="close" c="text-[11px]" /></button>
    </span>`)}</div>`;
  }

  // ------------------------------------------------------------------ zone de saisie
  // Dictee locale : le micro est enregistre dans la fenetre, puis transcrit par le serveur
  // du chat sur ce PC (rien ne part sur Internet). Un clic pour parler, un clic pour finir.
  function Micro({ ajouter }) {
    const [phase, setPhase] = useState("repos"); // repos | ecoute | transcrit
    const prise = useRef(null);
    async function basculer() {
      if (phase === "ecoute") { prise.current.stop(); return; }
      if (phase !== "repos") return;
      try {
        const flux = await navigator.mediaDevices.getUserMedia({ audio: true });
        api("/api/dictee/prepare", { method: "POST" }).catch(() => {}); // le modele se charge pendant la phrase
        const morceaux = [], enr = new MediaRecorder(flux);
        enr.ondataavailable = (ev) => { if (ev.data.size) morceaux.push(ev.data); };
        enr.onstop = async () => {
          flux.getTracks().forEach((piste) => piste.stop()); // le micro est rendu tout de suite
          setPhase("transcrit");
          try {
            const r = await api("/api/dictee", { method: "POST", body: new Blob(morceaux, { type: enr.mimeType }) });
            if (r.texte) ajouter(r.texte); else signaler("Je n'ai rien entendu. Réessaie en parlant plus près du micro.");
          } catch (err) { signaler(err); }
          setPhase("repos");
        };
        prise.current = enr; enr.start(); setPhase("ecoute");
      } catch (err) {
        signaler(err && err.name === "NotAllowedError" ? "Le micro est refusé pour ce chat. Autorise-le quand la fenêtre le demande, puis réessaie." : "Micro indisponible : " + ((err && err.message) || err));
      }
    }
    const ecoute = phase === "ecoute";
    return html`<button type="button" onClick=${basculer} disabled=${phase === "transcrit"}
      title=${ecoute ? "Arrêter et écrire ce que j'ai dit" : phase === "transcrit" ? "Transcription en cours…" : "Dicter (transcription sur ce PC, rien n'est envoyé sur Internet)"}
      className=${"w-7 h-7 rounded flex items-center justify-center flex-shrink-0 transition-colors " + (ecoute ? "bg-rose-600 text-white animate-pulse" : "text-mutedText hover:text-mainText hover:bg-app")}>
      ${phase === "transcrit" ? html`<span className="w-3.5 h-3.5 rounded-full border-2 border-cobalt border-t-transparent animate-spin"></span>` : html`<${Icone} n=${ecoute ? "stop" : "mic"} c="text-[18px]" />`}
    </button>`;
  }
  function Saisie() {
    const actif = utiliser((e) => e.actif), enCours = utiliser((e) => !!(e.sessions[e.actif] && e.sessions[e.actif].enCours)), pret = utiliser((e) => e.connexion === "pret");
    const nbPieces = utiliser((e) => e.pieces.length);
    const [texte, setTexte] = useState(""); const [envoi, setEnvoi] = useState(false);
    const zone = useRef(null);
    useEffect(() => { if (zone.current) zone.current.focus(); }, [actif]);
    async function partir() {
      const t = texte.trim(); if ((!t && !nbPieces) || envoi || !pret) return;
      setEnvoi(true);
      const ok = await envoyer(t || "Regarde les pièces jointes.", etat.pieces);
      setEnvoi(false);
      if (ok) { setTexte(""); maj((e) => ({ ...e, pieces: VIDE })); }
    }
    const vide = !texte.trim() && !nbPieces;
    return html`<div className="px-5 pb-4 pt-3 border-t border-borderSubtle bg-surface">
      <div className="border border-borderSubtle focus-within:border-cobalt rounded-custom bg-surface p-2.5 transition-colors">
        <${Pieces} />
        <div className="flex items-end gap-2 px-1">
          <${MenuPlus} />
          <textarea ref=${zone} rows="1" value=${texte} placeholder=${enCours ? "Ajoute une précision pendant que Codex travaille…" : "Écris ton message…"}
            onChange=${(ev) => setTexte(ev.target.value)}
            onKeyDown=${(ev) => { if (ev.key === "Enter" && !ev.shiftKey && !ev.nativeEvent.isComposing) { ev.preventDefault(); partir(); } }}
            onPaste=${(ev) => { const f = [...ev.clipboardData.files]; if (f.length) { ev.preventDefault(); joindre(f); } }}
            className="w-full bg-transparent border-none outline-none resize-none text-[13.5px] text-mainText placeholder-mutedText max-h-[220px] min-h-[26px] py-1 leading-relaxed"></textarea>
          <${Micro} ajouter=${(dit) => { setTexte((t) => (t.trim() ? t.replace(/\s+$/, "") + " " : "") + dit); if (zone.current) zone.current.focus(); }} />
          ${enCours && vide
            ? html`<button type="button" title="Arrêter" onClick=${interrompre} className="w-7 h-7 rounded bg-mainText hover:bg-black text-white flex items-center justify-center flex-shrink-0"><${Icone} n="stop" c="text-[16px]" /></button>`
            : html`<button type="button" title="Envoyer" disabled=${vide || envoi || !pret} onClick=${partir} className="w-7 h-7 rounded bg-cobalt hover:bg-cobalt-hover disabled:bg-gray-200 disabled:text-gray-400 text-white flex items-center justify-center transition-colors flex-shrink-0"><${Icone} n="arrow_upward" c="text-[16px]" /></button>`}
        </div>
        <div className="flex items-center gap-2 mt-2 pt-2 border-t border-borderSubtle/60 px-1">
          <${ChoixDossier} /><${ChoixModele} /><${ChoixMode} />
          <span className="text-[11px] text-mutedText ml-auto font-mono hidden md:block">Entrée pour envoyer · Maj+Entrée pour une ligne</span>
        </div>
      </div>
    </div>`;
  }

  // ------------------------------------------------------------------ colonne centrale
  function Taches({ plan }) {
    if (!plan || !plan.etapes.length) return null;
    const faites = plan.etapes.filter((x) => x.status === "completed").length;
    return html`<div className="max-w-[780px] border border-borderSubtle rounded-custom bg-surface p-3.5 space-y-2.5">
      <div className="flex items-center justify-between border-b border-borderSubtle/60 pb-2"><span className="flex items-center gap-2"><${Icone} n="format_list_bulleted" c="text-cobalt text-[17px]" /><span className="font-heading font-semibold text-[13px]">${plan.etapes.length} étape${plan.etapes.length > 1 ? "s" : ""}</span></span><span className="text-[11.5px] font-mono text-mutedText">${faites} / ${plan.etapes.length} terminée${faites > 1 ? "s" : ""}</span></div>
      <div className="space-y-1.5 text-[12.5px]">${plan.etapes.map((x, i) => x.status === "completed"
        ? html`<div key=${i} className="flex items-center gap-2.5 text-mutedText"><span className="w-4 h-4 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center flex-shrink-0"><${Icone} n="check" c="text-[12px]" /></span><span className="line-through">${x.step}</span></div>`
        : x.status === "inProgress"
          ? html`<div key=${i} className="flex items-center gap-2.5 font-medium bg-cobalt-light/40 px-2 py-1.5 rounded-custom border border-cobalt/15"><span className="w-4 h-4 rounded-full border-2 border-cobalt border-t-transparent animate-spin flex-shrink-0"></span><span>${x.step}</span></div>`
          : html`<div key=${i} className="flex items-center gap-2.5 text-mutedText"><span className="w-4 h-4 rounded-full border border-gray-300 flex-shrink-0"></span><span>${x.step}</span></div>`)}</div>
    </div>`;
  }
  function Etape({ fil, p }) {
    return html`<div className="max-w-[780px] border border-borderSubtle bg-app/60 rounded-custom p-4 space-y-3 apparait">
      <div className="flex items-center justify-between text-amberWarn"><span className="flex items-center gap-2"><${Icone} n="info" c="text-[16px]" /><span className="font-heading tracking-wide uppercase text-[11px] font-bold">Prochaine étape</span></span>
        <button type="button" title="Fermer" onClick=${() => majSession(fil, (s) => ({ ...s, prochaine: null }))} className="text-mutedText hover:text-mainText"><${Icone} n="close" c="text-[15px]" /></button></div>
      <p className="text-[13px] text-gray-700 leading-relaxed">${p.recap}</p>
      ${p.question ? html`<p className="text-[13.5px] font-bold text-mainText">${p.question}</p>` : null}
      ${p.boutons.length ? html`<div className="flex flex-wrap items-center gap-2.5 pt-0.5">${p.boutons.map((b, i) => html`<button key=${b} type="button" onClick=${() => { majSession(fil, (s) => ({ ...s, prochaine: null })); envoyer(b, []); }} className=${"px-4 py-2 text-[12.5px] font-medium rounded-custom transition-colors " + (i === 0 ? "bg-mainText hover:bg-black text-white" : "bg-surface hover:bg-white text-gray-700 border border-borderSubtle")}>${b}</button>`)}</div>` : null}
    </div>`;
  }
  // Sous la derniere reponse de chaque tour termine : copier, dupliquer la session
  // jusqu'ici, epingler la session, lire la reponse a voix haute, et quand elle a ete ecrite.
  if (window.speechSynthesis) speechSynthesis.getVoices(); // la liste des voix se remplit a la premiere demande
  const texteALire = (t) => t.replace(/```[\s\S]*?```/g, " ").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*_`#>|]/g, "");
  function Actions({ fil, it }) {
    const epingle = utiliser((e) => (e.reglages.epingles || VIDE).includes(fil));
    const [copie, setCopie] = useState(false), [lecture, setLecture] = useState(false);
    useEffect(() => () => { if (lecture) speechSynthesis.cancel(); }, [lecture]);
    const copier = () => navigator.clipboard.writeText(it.text).then(() => { setCopie(true); setTimeout(() => setCopie(false), 1500); }).catch(signaler);
    const lire = () => {
      if (lecture) { speechSynthesis.cancel(); setLecture(false); return; }
      // Voix installee sur le PC uniquement : le texte lu ne part pas sur Internet.
      const voix = speechSynthesis.getVoices().find((v) => v.localService && v.lang.toLowerCase().startsWith("fr"));
      if (!voix) { signaler("Aucune voix française installée sur ce PC pour lire la réponse."); return; }
      const u = new SpeechSynthesisUtterance(texteALire(it.text)); u.voice = voix; u.lang = voix.lang; u.onend = u.onerror = () => setLecture(false);
      speechSynthesis.cancel(); speechSynthesis.speak(u); setLecture(true);
    };
    const bouton = (icone, titre, action, actif) => html`<button type="button" title=${titre} onClick=${action} className=${"w-7 h-7 rounded flex items-center justify-center transition-colors " + (actif ? "text-cobalt bg-cobalt-light" : "text-mutedText hover:text-mainText hover:bg-app")}><${Icone} n=${icone} c="text-[16px]" /></button>`;
    return html`<div className="flex items-center gap-0.5 -mt-1.5 text-mutedText">
      ${bouton(copie ? "check" : "content_copy", copie ? "Copié" : "Copier la réponse", copier, copie)}
      ${it.tour ? bouton("call_split", "Dupliquer la session à partir d'ici", () => dupliquer(fil, it.tour)) : null}
      ${bouton("push_pin", epingle ? "Désépingler la session" : "Épingler la session", () => basculerEpingle(fil), epingle)}
      ${window.speechSynthesis ? bouton(lecture ? "stop" : "volume_up", lecture ? "Arrêter la lecture" : "Lire la réponse à voix haute", lire, lecture) : null}
      ${it.quand ? html`<span className="ml-2 text-[11.5px]">${quand(it.quand)}</span>` : null}
    </div>`;
  }
  function Accueil() {
    const dossier = utiliser((e) => e.reglages.dossier), fils = utiliser((e) => e.fils);
    const [valide, setValide] = useState(null);
    const connus = useMemo(() => [...new Set(fils.map((f) => f.cwd).filter(Boolean))].slice(0, 30), [fils]);
    useEffect(() => {
      if (!dossier) { setValide(null); return undefined; }
      const t = setTimeout(() => api("/api/dossier?chemin=" + encodeURIComponent(dossier)).then((r) => setValide(r.existe)).catch(() => setValide(null)), 250);
      return () => clearTimeout(t);
    }, [dossier]);
    return html`<div className="h-full flex items-center justify-center px-8"><div className="w-full max-w-[560px] space-y-5 apparait">
      <div><h2 className="font-heading font-semibold text-[26px] tracking-tight leading-tight">Nouvelle session</h2><p className="text-[13.5px] text-mutedText mt-1.5">Choisis le dossier où Codex va travailler, puis écris ta demande en bas.</p></div>
      <div className="space-y-1.5">
        <label htmlFor="dossier" className="text-[11px] font-semibold text-mutedText tracking-wider uppercase">Dossier de travail</label>
        <div className=${"flex items-center gap-2 px-3 py-2.5 bg-surface rounded-custom border " + (valide === false ? "border-rose-400" : "border-borderSubtle focus-within:border-cobalt")}>
          <${Icone} n="folder" c="text-amberWarn text-[18px]" />
          <input id="dossier" list="dossiers-connus" value=${dossier} onChange=${(ev) => regler({ dossier: ev.target.value })} placeholder="Choisis un dossier de travail" spellCheck="false" className="w-full bg-transparent outline-none font-mono text-[12.5px]" />
          <datalist id="dossiers-connus">${connus.map((c) => html`<option key=${c} value=${c} />`)}</datalist>
          ${valide === true ? html`<${Icone} n="check_circle" c="text-emerald-600 text-[17px]" />` : valide === false ? html`<${Icone} n="error" c="text-rose-500 text-[17px]" />` : null}
          <button type="button" onClick=${() => api("/api/choisir", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ genre: "dossier" }) }).then((r) => r.chemins[0] && regler({ dossier: r.chemins[0] })).catch(signaler)} className="flex-shrink-0 px-2.5 py-1 rounded-custom border border-borderSubtle bg-app hover:bg-[#efefe9] text-[12px] font-medium text-gray-800">Parcourir…</button>
        </div>
        ${valide === false ? html`<p className="text-[12px] text-rose-600">Ce dossier n'existe pas sur ce PC.</p>` : html`<p className="text-[12px] text-mutedText">Clique sur Parcourir, colle un chemin, ou reprends un dossier déjà utilisé.</p>`}
      </div>
    </div></div>`;
  }
  function Conversation({ fil }) {
    const s = utiliser((e) => e.sessions[fil]) || null;
    const items = (s && s.items) || VIDE, demandes = utiliser((e) => e.demandes);
    const boite = useRef(null), colle = useRef(true); const [enBas, setEnBas] = useState(true);
    const miennes = demandes.filter((d) => d.params && d.params.threadId === fil);
    // La derniere reponse de chaque tour TERMINE recoit les boutons (copier, dupliquer...).
    const tourEnCours = s && s.enCours;
    const fins = useMemo(() => {
      const derniere = new Map();
      for (const it of items) if (it.type === "agentMessage" && it.text && it.tour) derniere.set(it.tour, it.id);
      return new Set([...derniere].filter(([tour]) => tour !== tourEnCours).map(([, id]) => id));
    }, [items, tourEnCours]);
    // Une suite d'actions techniques devient un seul groupe repliable. Le dernier groupe
    // du tour en cours est « vivant » : il s'affiche sous la liste des etapes.
    const [segments, vivante] = useMemo(() => {
      const liste = []; let groupe = null;
      for (const it of items) {
        if (sansAffichage(it)) continue;
        if (ACTIONS_GROUPEES.has(it.type)) { if (!groupe) { groupe = { id: it.id, groupe: [] }; liste.push(groupe); } groupe.groupe.push(it); }
        else { groupe = null; liste.push({ it }); }
      }
      const fin = liste[liste.length - 1];
      const enVie = tourEnCours && fin && fin.groupe && fin.groupe[fin.groupe.length - 1].tour === tourEnCours ? liste.pop() : null;
      return [liste, enVie];
    }, [items, tourEnCours]);
    const dernierTexte = items.length ? (items[items.length - 1].text || items[items.length - 1].aggregatedOutput || "").length : 0;
    useEffect(() => { const b = boite.current; if (b && colle.current) b.scrollTop = b.scrollHeight; }, [items.length, dernierTexte, miennes.length, s && s.prochaine, s && s.plan]);
    useEffect(() => { colle.current = true; setEnBas(true); }, [fil]);
    const descendre = () => { const b = boite.current; colle.current = true; b.scrollTop = b.scrollHeight; setEnBas(true); };
    return html`<div ref=${boite} onScroll=${(ev) => { const b = ev.currentTarget; colle.current = b.scrollHeight - b.scrollTop - b.clientHeight < 140; setEnBas(colle.current); }} className="flex-1 overflow-y-auto px-8 py-6">
      <div className="space-y-4 mx-auto max-w-[860px] pb-24">
        ${s && s.curseur ? html`<div className="flex justify-center"><button type="button" onClick=${() => chargerPlusAncien(fil)} className="text-[12px] text-cobalt hover:underline">Afficher les échanges plus anciens</button></div>` : null}
        ${s && !s.charge ? html`<p className="text-[12.5px] text-mutedText font-mono">Chargement de la session…</p>` : null}
        ${segments.flatMap((seg) => (seg.groupe ? [html`<${Groupe} key=${"groupe-" + seg.id} items=${seg.groupe} />`]
          : fins.has(seg.it.id) ? [html`<${Element} key=${seg.it.id} it=${seg.it} />`, html`<${Actions} key=${seg.it.id + "-actions"} fil=${fil} it=${seg.it} />`]
          : [html`<${Element} key=${seg.it.id} it=${seg.it} />`]))}
        ${s && s.enCours ? html`<${Taches} plan=${s.plan} />` : null}
        ${vivante ? html`<${Groupe} key=${"groupe-" + vivante.id} items=${vivante.groupe} vivant=${true} />`
          : s && s.enCours && !miennes.length ? html`<div className="flex items-center gap-2 text-[12.5px] text-mutedText"><span className="w-3 h-3 rounded-full border-2 border-cobalt border-t-transparent animate-spin"></span>Codex travaille…</div>` : null}
        ${miennes.map((d) => html`<${Demande} key=${d.id} d=${d} />`)}
        ${s && s.erreur ? html`<div className="max-w-[780px] flex items-start gap-2 border border-rose-200 bg-rose-50 text-rose-700 rounded-custom px-3 py-2.5 text-[12.5px]"><${Icone} n="error" c="text-[16px] mt-0.5" /><span className="whitespace-pre-wrap">${s.erreur}</span></div>` : null}
        ${s && s.prochaine && !s.enCours ? html`<${Etape} fil=${fil} p=${s.prochaine} />` : null}
      </div>
      ${enBas ? null : html`<div className="sticky bottom-0 h-0 flex justify-center items-end"><button type="button" title="Revenir en bas de la discussion" onClick=${descendre} className="flex-shrink-0 w-9 h-9 rounded-full bg-surface border border-borderSubtle shadow-lg text-gray-700 hover:text-cobalt hover:border-cobalt/40 flex items-center justify-center transition-colors apparait"><${Icone} n="arrow_downward" c="text-[18px]" /></button></div>`}
    </div>`;
  }
  function Centre() {
    const actif = utiliser((e) => e.actif), fil = utiliser((e) => e.fils.find((f) => f.id === e.actif)) || null;
    const enCours = utiliser((e) => !!(e.sessions[e.actif] && e.sessions[e.actif].enCours)), connexion = utiliser((e) => e.connexion), erreur = utiliser((e) => e.erreur);
    const erreurMoteur = utiliser((e) => e.erreurMoteur);
    const sansCompte = utiliser((e) => e.compte === null && e.compteRequis);
    const bandeau = connexion === "coupe" ? "Connexion au chat perdue. Nouvelle tentative…" : connexion === "arrete" ? "Le moteur Codex est arrêté : les relances automatiques n'ont pas suffi." : connexion === "connexion" ? "Connexion au moteur Codex…"
      : sansCompte ? "Codex n'est pas connecté. Connecte-toi dans la colonne de droite : abonnement ChatGPT ou clé API." : "";
    const secours = utiliser((e) => !!(e.diagnostic && e.diagnostic.secours));
    const sansCodex = utiliser((e) => !!(e.diagnostic && e.diagnostic.codex === false)), installation = utiliser((e) => e.installation);
    const ecranInstallation = !installation ? null : html`<main className="relative flex-1 flex flex-col items-center justify-center h-full bg-surface min-w-0 gap-3 px-8 text-center"><span className="w-6 h-6 rounded-full border-2 border-cobalt border-t-transparent animate-spin"></span><p className="font-heading font-semibold text-[17px]">Installation de Codex CLI…</p><p className="text-[13px] text-mutedText max-w-md">Windows télécharge et installe le programme officiel d'OpenAI. Deux à trois minutes ; le chat démarre tout seul ensuite.</p></main>`;
    const ecranSansCodex = !(sansCodex && connexion === "arrete") ? null : html`<main className="relative flex-1 flex flex-col items-center justify-center h-full bg-surface min-w-0 gap-4 px-8 text-center">
      <h2 className="font-heading font-semibold text-[24px] tracking-tight">Il manque Codex CLI</h2>
      <p className="text-[13.5px] text-mutedText max-w-md leading-relaxed">Ce chat pilote Codex CLI, le programme officiel d'OpenAI. Il n'est pas encore installé sur ce PC. Le chat peut l'installer pour toi, puis te demander de te connecter avec ton compte ChatGPT ou une clé API.</p>
      <button type="button" onClick=${installerCodex} className="px-4 py-2 bg-cobalt hover:bg-cobalt-hover text-white text-[13.5px] font-medium rounded-custom">Installer Codex CLI</button>
      ${erreur ? html`<p className="text-[12.5px] text-rose-600 max-w-md break-words">${erreur}</p>` : null}
      <p className="text-[11.5px] text-mutedText max-w-md">Rien ne s'installe sans ton accord. Installation à la main : github.com/openai/codex</p></main>`;
    const avis = bandeau || (secours ? "Windows a réservé le port habituel du chat : il tourne sur un port de secours, tout fonctionne. « Réparer » lui rend son port pour de bon." : "");
    const reparation = connexion === "arrete" ? ["Relancer le moteur", "moteur"] : !bandeau && secours ? ["Réparer", "port"] : null;
    const [survol, setSurvol] = useState(false);
    const glisse = (ev) => { if ([...ev.dataTransfer.types].includes("Files")) { ev.preventDefault(); setSurvol(true); } };
    if (ecranInstallation || ecranSansCodex) return ecranInstallation || ecranSansCodex; // apres tous les hooks
    return html`<main onDragOver=${glisse} onDragLeave=${(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget)) setSurvol(false); }} onDrop=${(ev) => { ev.preventDefault(); setSurvol(false); deposer(ev.dataTransfer); }} className="relative flex-1 flex flex-col h-full bg-surface min-w-0 overflow-hidden">
      ${survol ? html`<div className="absolute inset-3 z-40 rounded-custom border-2 border-dashed border-cobalt bg-cobalt-light/80 flex items-center justify-center pointer-events-none"><span className="flex items-center gap-2 font-heading font-semibold text-cobalt text-[15px]"><${Icone} n="upload_file" c="text-[22px]" />Dépose tes fichiers et tes photos ici</span></div>` : null}
      <header className="h-12 border-b border-borderSubtle px-6 flex items-center justify-between flex-shrink-0 gap-4">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="font-heading font-semibold text-[14px] truncate">${fil ? titreFil(fil) : "Nouvelle session"}</h1>
          ${enCours ? html`<span className="text-[11px] font-mono bg-cobalt-light text-cobalt border border-cobalt/20 px-2 py-0.5 rounded-full flex items-center gap-1.5 flex-shrink-0"><span className="w-1.5 h-1.5 rounded-full bg-cobalt animate-pulse"></span>Travaille</span>`
            : connexion === "pret" ? html`<span className="text-[11px] font-mono bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full flex items-center gap-1.5 flex-shrink-0"><span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Prêt</span>` : null}
        </div>
        ${fil ? html`<span className="text-[11.5px] font-mono text-mutedText truncate" title=${fil.cwd}>${fil.cwd}</span>` : null}
      </header>
      ${avis ? html`<div className="px-6 py-2 bg-amber-50 border-b border-amberWarn/30 text-amberWarn text-[12.5px] flex items-center gap-2"><${Icone} n="sync_problem" c="text-[16px]" /><span className="flex-1">${avis}</span>${reparation ? html`<button type="button" onClick=${() => reparer(reparation[1])} className="flex-shrink-0 px-2.5 py-1 rounded-custom bg-amberWarn text-white font-medium hover:opacity-90">${reparation[0]}</button>` : null}</div>` : null}
      ${connexion === "arrete" && erreurMoteur ? html`<details className="px-6 py-2 border-b border-borderSubtle text-[12px] flex-shrink-0"><summary className="cursor-pointer">Détail du démarrage de Codex</summary><p className="mt-1 break-words font-mono">${erreurMoteur}</p></details>` : null}
      ${erreur ? html`<div className="px-6 py-2 bg-rose-50 border-b border-rose-200 text-rose-700 text-[12.5px] flex items-center justify-between gap-3"><span className="flex items-center gap-2 min-w-0"><${Icone} n="error" c="text-[16px] flex-shrink-0" /><span className="truncate">${erreur}</span></span><button type="button" onClick=${() => maj((e) => ({ ...e, erreur: null }))} className="hover:text-rose-900 flex-shrink-0"><${Icone} n="close" c="text-[16px]" /></button></div>` : null}
      ${actif ? html`<${Conversation} fil=${actif} />` : html`<div className="flex-1 overflow-y-auto"><${Accueil} /></div>`}
      <${Saisie} />
    </main>`;
  }

  // ------------------------------------------------------------------ colonne de droite
  const Titre = ({ children, droite }) => html`<div className="flex items-center justify-between"><span className="font-heading font-semibold text-[12.5px] uppercase tracking-wider">${children}</span>${droite ? html`<span className="text-[11px] font-mono text-mutedText">${droite}</span>` : null}</div>`;
  const Carte = ({ icone, couleur, nom, droite, children }) => html`<div className="border border-borderSubtle rounded-custom bg-surface p-3 space-y-2.5"><div className="flex items-center justify-between"><span className="flex items-center gap-1.5 font-medium text-[12.5px]"><${Icone} n=${icone} c=${"text-[16px] " + couleur} />${nom}</span>${droite}</div>${children}</div>`;
  const Pastille = ({ ok, texte }) => html`<span className=${"text-[10.5px] font-mono px-1.5 py-0.5 rounded border " + (ok ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-app text-mutedText border-borderSubtle")}>${texte}</span>`;

  function Contexte({ usage }) {
    const d = (usage && usage.last) || null, fenetre = (usage && usage.modelContextWindow) || 0;
    const cache = d ? d.cachedInputTokens || 0 : 0, entree = d ? Math.max(0, (d.inputTokens || 0) - cache) : 0, raison = d ? d.reasoningOutputTokens || 0 : 0, sortie = d ? Math.max(0, (d.outputTokens || 0) - raison) : 0;
    const total = d ? d.totalTokens || 0 : 0, pct = fenetre ? Math.min(100, Math.round((total / fenetre) * 100)) : 0;
    const part = (n) => ({ width: (fenetre ? (n / fenetre) * 100 : 0) + "%" });
    const legende = [["Entrée", entree, "bg-cobalt"], ["En cache", cache, "bg-sky-400"], ["Sortie", sortie, "bg-amber-500"], ["Raisonnement", raison, "bg-slate-500"]];
    return html`<div className="space-y-3">
      <${Titre} droite=${d ? html`<span className="text-cobalt font-medium">${pct} % utilisé</span>` : "en attente"}>Contexte<//>
      <div className="space-y-1.5">
        <div className="w-full h-2 rounded-full bg-app overflow-hidden flex border border-borderSubtle/60">${legende.map(([nom, n, c]) => html`<div key=${nom} className=${"h-full " + c} style=${part(n)} title=${nom + " : " + compter(n)}></div>`)}</div>
        <div className="flex justify-between text-[11px] font-mono text-mutedText"><span>${d ? `${compter(total)} / ${compter(fenetre)}` : "Aucun échange dans cette page"}</span>${usage && usage.total ? html`<span title="Total consommé depuis le début de la session">Σ ${compter(usage.total.totalTokens)}</span>` : null}</div>
      </div>
      <div className="grid grid-cols-2 gap-2 bg-app/60 p-2.5 rounded-custom border border-borderSubtle/70 text-[11.5px]">${legende.map(([nom, n, c]) => html`<div key=${nom} className="flex items-center gap-2"><span className=${"w-2.5 h-2.5 rounded-sm flex-shrink-0 " + c}></span><span className="text-mutedText truncate">${nom}</span><span className="font-mono text-gray-800 font-medium ml-auto">${d ? compter(n) : "–"}</span></div>`)}</div>
    </div>`;
  }
  function MemPalace({ fil, cwdAile }) {
    const statut = utiliser((e) => e.mcp.mempalace); const [q, setQ] = useState(""); const [res, setRes] = useState(null); const [charge, setCharge] = useState(false); const [toutes, setToutes] = useState(false);
    async function chercher(ev) {
      ev.preventDefault(); if (!q.trim() || charge) return;
      if (!fil) { signaler("Ouvre ou démarre une session : MemPalace passe par le moteur Codex."); return; }
      setCharge(true);
      try {
        await assurerDansMoteur(fil);
        const args = { query: q.trim(), limit: 5 }; if (!toutes && cwdAile) args.wing = cwdAile;
        const r = await appeler("mcpServer/tool/call", { threadId: fil, server: "mempalace", tool: "mempalace_search", arguments: args });
        const texte = (r.content || []).map((c) => c.text || "").join("");
        let liste; try { liste = JSON.parse(texte).results || []; } catch { liste = [{ text: texte }]; }
        setRes(r.isError ? [{ text: texte || "Erreur MemPalace" }] : liste);
      } catch (err) { signaler(err); } finally { setCharge(false); }
    }
    return html`<${Carte} icone="database" couleur="text-cobalt" nom="MemPalace" droite=${html`<${Pastille} ok=${statut && statut.statut === "ready"} texte=${statut ? (statut.statut === "ready" ? "Connecté" : statut.statut === "starting" ? "Démarrage" : "Hors ligne") : "En veille"} />`}>
      <form onSubmit=${chercher} className="relative"><${Icone} n="search" c="absolute left-1.5 top-1.5 text-[14px] text-mutedText" /><input value=${q} onChange=${(ev) => setQ(ev.target.value)} placeholder="Chercher dans la mémoire" className="w-full bg-app border border-borderSubtle rounded text-[11.5px] pl-6 pr-2 py-1 outline-none focus:border-cobalt" /></form>
      <label className="flex items-center gap-1.5 text-[11px] text-mutedText cursor-pointer"><input type="checkbox" checked=${toutes} onChange=${(ev) => setToutes(ev.target.checked)} className="accent-[#2447d8]" />Toutes les ailes${!toutes && cwdAile ? html`<span className="font-mono ml-auto">aile ${cwdAile}</span>` : null}</label>
      ${charge ? html`<p className="text-[11px] font-mono text-mutedText">Recherche…</p>` : res ? (res.length ? html`<div className="space-y-1 max-h-[260px] overflow-y-auto">${res.map((x, i) => html`<details key=${i} className="p-1.5 bg-app/80 rounded border border-borderSubtle/60 text-[11px]"><summary className="cursor-pointer flex items-center justify-between gap-2"><span className="truncate text-gray-800">${(x.text || "").replace(/\s+/g, " ").slice(0, 70)}</span><span className="font-mono text-mutedText text-[10px] flex-shrink-0">${x.wing || ""}${x.similarity != null ? " · " + Math.round(x.similarity * 100) + " %" : ""}</span></summary><p className="mt-1.5 whitespace-pre-wrap text-gray-700 leading-relaxed">${(x.text || "").slice(0, 1800)}</p></details>`)}</div>` : html`<p className="text-[11px] text-mutedText">Rien trouvé.</p>`) : null}
    <//>`;
  }
  // L'aile (dossier du coffre) est devinee depuis le dossier de travail ; la liste permet
  // de la corriger, et le choix est retenu pour ce dossier.
  function Obsidian({ info, choisirAile, ouvrirNote }) {
    const liste = info && info.ailes && info.ailes.length
      ? html`<select value=${info.aile} onChange=${(ev) => choisirAile(ev.target.value)} title="Aile du coffre utilisée pour ce dossier. Change-la si ce n'est pas la bonne." className="max-w-[150px] text-[10.5px] font-mono text-gray-700 bg-app border border-borderSubtle rounded px-1 py-0.5 outline-none focus:border-cobalt cursor-pointer">${info.ailes.map((a) => html`<option key=${a} value=${a}>${a}</option>`)}</select>`
      : html`<span className="text-[10.5px] font-mono text-mutedText">${info ? (info.coffre ? "aile " + info.aile : "coffre absent") : "…"}</span>`;
    return html`<${Carte} icone="menu_book" couleur="text-purple-700" nom="Obsidian" droite=${liste}>
      <div className="text-[11.5px]">${info && info.notes.length ? info.notes.map((n, i) => html`<button key=${n.chemin} type="button" onClick=${() => ouvrirNote(n)} title=${n.chemin} className=${"w-full flex items-center justify-between gap-2 py-1 text-left hover:text-cobalt " + (i ? "border-t border-borderSubtle/50" : "")}><span className="truncate text-gray-800">${n.nom.replace(/\.md$/, "")}</span><span className="text-[10.5px] font-mono text-mutedText flex-shrink-0">${quand(n.maj)}</span></button>`) : html`<p className="text-mutedText">${info ? "Aucune note pour ce dossier." : "Lecture du coffre…"}</p>`}</div>
    <//>`;
  }
  function Graphify({ cwd }) {
    const [info, setInfo] = useState(null); const [charge, setCharge] = useState(false);
    const lire = () => (cwd ? api("/api/memoire/graphify?cwd=" + encodeURIComponent(cwd)).then(setInfo).catch(() => setInfo({ absent: true })) : setInfo(null));
    useEffect(() => { lire(); }, [cwd]);
    async function mettreAJour() {
      setCharge(true);
      try { const r = await api("/api/memoire/graphify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cwd }) }); if (r.code !== 0) signaler("Graphify a échoué : " + r.sortie.slice(-300)); await lire(); }
      catch (err) { signaler(err); } finally { setCharge(false); }
    }
    return html`<${Carte} icone="hub" couleur="text-emerald-600" nom="Graphify" droite=${html`<span className=${"w-2 h-2 rounded-full " + (info && info.present ? "bg-emerald-500" : "bg-gray-300")}></span>`}>
      <p className="text-[11.5px] text-gray-700">${!cwd ? "Ouvre une session pour voir la carte du dossier." : !info ? "Lecture…" : info.absent ? "Dossier introuvable sur ce PC." : info.present ? html`Carte du ${new Date(info.maj * 1000).toLocaleDateString("fr-BE", { day: "numeric", month: "short" })}${info.noeuds != null ? html` · <span className="font-mono font-medium text-gray-900">${info.noeuds} nœuds</span>` : null}` : "Pas encore de carte pour ce dossier."}</p>
      ${cwd && info && info.outil ? html`<button type="button" disabled=${charge} onClick=${mettreAJour} className="w-full py-1.5 bg-app hover:bg-[#efefe9] disabled:opacity-60 text-gray-800 border border-borderSubtle text-[11.5px] font-medium rounded-custom transition-colors flex items-center justify-center gap-1.5"><${Icone} n="refresh" c=${"text-[14px] " + (charge ? "animate-spin" : "")} />${charge ? "Calcul en cours…" : info.present ? "Mettre à jour" : "Créer la carte"}</button>` : null}
    <//>`;
  }
  function Note({ note, fermer }) {
    const [texte, setTexte] = useState(null);
    useEffect(() => { api("/api/memoire/note?chemin=" + encodeURIComponent(note.chemin)).then((r) => setTexte(r.texte)).catch((err) => setTexte("Lecture impossible : " + err.message)); }, [note.chemin]);
    useEffect(() => { const k = (ev) => ev.key === "Escape" && fermer(); document.addEventListener("keydown", k); return () => document.removeEventListener("keydown", k); }, [fermer]);
    return html`<div className="fixed inset-0 z-[60] bg-mainText/30 flex items-center justify-center p-8" onClick=${fermer}><div onClick=${(ev) => ev.stopPropagation()} className="bg-surface rounded-custom border border-borderSubtle shadow-2xl w-full max-w-[760px] max-h-full flex flex-col apparait">
      <div className="h-12 px-5 border-b border-borderSubtle flex items-center justify-between flex-shrink-0"><span className="flex items-center gap-2 min-w-0"><${Icone} n="menu_book" c="text-purple-700 text-[17px]" /><span className="font-heading font-semibold text-[13.5px] truncate">${note.nom}</span></span><button type="button" onClick=${fermer} className="text-mutedText hover:text-mainText"><${Icone} n="close" /></button></div>
      <div className="p-5 overflow-y-auto">${texte == null ? html`<p className="text-[12.5px] text-mutedText font-mono">Lecture…</p>` : html`<${Riche} texte=${texte} />`}</div>
    </div></div>`;
  }
  // Statut de Codex et quota RESTANT, en haut a droite : la barre diminue quand tu consommes.
  // Compte : abonnement ChatGPT (page de connexion officielle) ou cle API. La cle est
  // tapee ici, transmise au moteur Codex sur ce PC, et le chat ne la garde pas.
  function Compte() {
    const compte = utiliser((e) => e.compte), enCours = utiliser((e) => e.connexionCompte), pret = utiliser((e) => e.connexion === "pret");
    const [ouvert, setOuvert] = useState(false), [parCle, setParCle] = useState(false), [cle, setCle] = useState("");
    if (compte === undefined) return null; // pas encore lu, ou moteur sans cette fonction
    const formule = compte && compte.planType && compte.planType !== "unknown" ? " · " + compte.planType : "";
    const libelle = !compte ? "Non connecté" : compte.type === "chatgpt" ? "Abonnement ChatGPT" + formule : compte.type === "apiKey" ? "Clé API" : compte.type;
    const fermer = () => { setOuvert(false); setParCle(false); setCle(""); };
    const avecCle = () => { const c = cle.trim(); if (!c) return; setCle(""); seConnecter({ type: "apiKey", apiKey: c }).then(fermer); };
    const petit = "w-full px-2.5 py-1.5 rounded-custom text-[12px] font-medium border transition-colors disabled:opacity-50 ";
    const clair = petit + "bg-surface hover:bg-app text-gray-800 border-borderSubtle";
    // Trois etapes : « Se connecter », puis le choix (abonnement ou cle API), puis le champ de la cle.
    const contenu = enCours ? html`<div className="space-y-1.5 text-[12px] text-gray-700"><p>Termine la connexion dans la page qui vient de s'ouvrir. Le chat se met à jour tout seul.</p>
          <div className="flex gap-3"><a href=${enCours.adresse} target="_blank" rel="noopener" className="text-cobalt hover:underline">Rouvrir la page</a><button type="button" onClick=${annulerConnexion} className="text-mutedText hover:text-mainText">Annuler</button></div></div>`
      : !ouvert ? (compte ? null : html`<button type="button" disabled=${!pret} onClick=${() => setOuvert(true)} className=${petit + "bg-mainText hover:bg-black text-white border-mainText"}>Se connecter</button>`)
      : parCle ? html`<div className="space-y-1.5 apparait">
          <label htmlFor="cle-api" className="block text-[11.5px] text-gray-700">Ta clé API OpenAI (facturée à l'usage)</label>
          <div className="flex gap-1.5">
            <input id="cle-api" type="password" autoComplete="off" spellCheck="false" autoFocus value=${cle} placeholder="sk-…" onChange=${(ev) => setCle(ev.target.value)} onKeyDown=${(ev) => { if (ev.key === "Enter") avecCle(); }} className="min-w-0 flex-1 bg-app border border-borderSubtle rounded-custom px-2 py-1.5 text-[12px] font-mono outline-none focus:border-cobalt" />
            <button type="button" disabled=${!pret || !cle.trim()} onClick=${avecCle} className="px-2.5 py-1.5 rounded-custom text-[12px] font-medium bg-mainText hover:bg-black text-white disabled:opacity-50 flex-shrink-0">Utiliser</button>
          </div>
          <p className="text-[10.5px] text-mutedText leading-snug">La clé est transmise à Codex sur ce PC. Le chat ne la garde pas.</p>
          <button type="button" onClick=${() => { setParCle(false); setCle(""); }} className="text-[11.5px] text-mutedText hover:text-mainText">Retour</button>
        </div>`
      : html`<div className="space-y-1.5 apparait">
          <button type="button" disabled=${!pret} onClick=${() => { seConnecter({ type: "chatgpt" }); fermer(); }} className=${petit + "bg-mainText hover:bg-black text-white border-mainText"}>Avec mon abonnement ChatGPT</button>
          <button type="button" disabled=${!pret} onClick=${() => setParCle(true)} className=${clair}>Avec une clé API</button>
          <div className="flex justify-between">${compte ? html`<button type="button" onClick=${() => { fermer(); seDeconnecter(); }} className="text-[11.5px] text-rose-600 hover:underline">Se déconnecter</button>` : html`<span></span>`}<button type="button" onClick=${fermer} className="text-[11.5px] text-mutedText hover:text-mainText">Annuler</button></div>
        </div>`;
    return html`<div className="px-4 py-3 border-b border-borderSubtle flex-shrink-0 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 min-w-0"><${Icone} n="account_circle" c=${"text-[18px] flex-shrink-0 " + (compte ? "text-emerald-600" : "text-amberWarn")} />
          <span className="min-w-0"><span className="block text-[12.5px] font-medium truncate">${libelle}</span>${compte && compte.email ? html`<span className="block text-[11px] font-mono text-mutedText truncate" title=${compte.email}>${compte.email}</span>` : null}</span></span>
        ${compte && !ouvert && !enCours ? html`<button type="button" onClick=${() => setOuvert(true)} className="text-[11.5px] text-cobalt hover:underline flex-shrink-0">Changer</button>` : null}
      </div>
      ${contenu}
    </div>`;
  }
  function Version() {
    const enCours = utiliser((e) => Object.values(e.sessions).some((x) => x.enCours));
    const [v, setV] = useState(null), [installe, setInstalle] = useState(false);
    const lire = () => api("/api/version").then(setV).catch(() => {});
    useEffect(() => { lire(); const t = setInterval(lire, 3600000); return () => clearInterval(t); }, []);
    if (!v || !v.installee) return null;
    const nouvelle = v.derniere && v.derniere.localeCompare(v.installee, "en", { numeric: true }) > 0 ? v.derniere : null;
    const dateInconnue = v.delai_heures > 0 && v.age_heures == null;
    const mettreAJour = () => {
      if (!window.confirm(`Mettre Codex à jour en ${nouvelle} ? Le moteur est arrêté puis relancé ; les sessions ouvertes sont conservées.`)) return;
      setInstalle(true);
      api("/api/maj", { method: "POST" }).then(setV).catch(signaler).finally(() => setInstalle(false));
    };
    return html`<div className="px-4 py-2.5 border-b border-borderSubtle flex-shrink-0 text-[12px] space-y-1.5">
      <div className="flex items-center justify-between gap-2"><span className="text-gray-700">Codex <span className="font-mono">${v.installee}</span></span>
        <span className=${"text-[11px] " + (nouvelle ? "text-amberWarn" : "text-mutedText")}>${!v.derniere ? "Vérification indisponible" : nouvelle ? "version " + nouvelle + " disponible" : "à jour"}</span></div>
      ${nouvelle ? (installe ? html`<p className="flex items-center gap-2 text-mutedText"><span className="w-3 h-3 rounded-full border-2 border-cobalt border-t-transparent animate-spin"></span>Mise à jour en cours, une à deux minutes…</p>`
        : dateInconnue ? html`<p className="text-[11px] text-mutedText leading-snug">Date de publication indisponible. Le délai de prudence reste actif.</p>`
        : v.attente_heures > 0 ? html`<p className="text-[11px] text-mutedText leading-snug">Mise à jour possible dans ${Math.ceil(v.attente_heures)} h : délai de prudence de ${Math.round(v.delai_heures)} h après la publication.</p>`
        : html`<button type="button" disabled=${enCours} title=${enCours ? "Attends la fin du travail en cours" : ""} onClick=${mettreAJour} className="w-full px-2.5 py-1.5 rounded-custom text-[12px] font-medium border border-borderSubtle bg-surface hover:bg-app disabled:opacity-50">Mettre à jour Codex</button>`) : null}
    </div>`;
  }
  function Reste() {
    const l = utiliser((e) => e.limites), connexion = utiliser((e) => e.connexion);
    const enCours = utiliser((e) => !!(e.sessions[e.actif] && e.sessions[e.actif].enCours));
    const p = l && l.primary, reste = p ? Math.max(0, 100 - Math.round(p.usedPercent)) : null;
    const etat = connexion === "pret" ? (enCours ? ["Travaille", "bg-cobalt animate-pulse"] : ["Prêt", "bg-emerald-500"])
      : connexion === "arrete" ? ["Moteur arrêté", "bg-rose-500"] : ["Connexion…", "bg-amber-500"];
    const couleur = reste == null ? "bg-gray-300" : reste > 40 ? "bg-emerald-500" : reste > 15 ? "bg-amber-500" : "bg-rose-500";
    const jours = p ? Math.round((p.windowDurationMins || 0) / 1440) : 0;
    return html`<div className="px-4 pt-3 pb-3.5 border-b border-borderSubtle flex-shrink-0 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-2 font-heading font-semibold text-[13.5px]"><span className=${"w-2 h-2 rounded-full " + etat[1]}></span>Codex · ${etat[0]}</span>
        ${l && l.planType ? html`<span className="text-[10.5px] font-mono text-mutedText bg-app px-1.5 py-0.5 rounded border border-borderSubtle">${l.planType}</span>` : null}
      </div>
      <div>
        <div className="flex items-baseline justify-between">
          <span className="text-[12px] text-gray-700">Quota restant${jours >= 2 ? ` (${jours} jours)` : ""}</span>
          <span className=${"font-mono font-semibold text-[15px] " + (reste != null && reste <= 15 ? "text-rose-600" : reste != null && reste <= 40 ? "text-amberWarn" : "text-mainText")}>${reste == null ? "–" : reste + " %"}</span>
        </div>
        <div className="mt-1.5 w-full h-2.5 rounded-full bg-gray-200 overflow-hidden" role="progressbar" aria-label="Quota restant" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${reste == null ? 0 : reste}>
          <div className=${"h-full rounded-full transition-all duration-700 " + couleur} style=${{ width: (reste == null ? 0 : reste) + "%" }}></div>
        </div>
        ${p && p.resetsAt ? html`<p className="mt-1.5 text-[10.5px] text-mutedText font-mono">Se recharge le ${new Date(p.resetsAt * 1000).toLocaleString("fr-BE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</p>` : reste == null ? html`<p className="mt-1.5 text-[10.5px] text-mutedText font-mono">Quota non communiqué par Codex</p>` : null}
      </div>
    </div>`;
  }
  function Gardes({ garde }) {
    if (!garde || !garde.total) return null;
    return html`<div className="space-y-2.5"><${Titre} droite=${garde.total + " exécutions"}>Garde-fous<//>
      <details className="bg-app/60 border border-borderSubtle rounded-custom text-[11.5px]"><summary className="px-3 py-2 cursor-pointer flex items-center justify-between"><span className="text-gray-700">Ce tour</span><span className="font-mono"><span className=${garde.bloques ? "text-amberWarn font-medium" : "text-mutedText"}>${garde.bloques} blocage${garde.bloques > 1 ? "s" : ""}</span> · <span className=${garde.echecs ? "text-rose-600 font-medium" : "text-mutedText"}>${garde.echecs} échec${garde.echecs > 1 ? "s" : ""}</span></span></summary>
        <div className="px-3 pb-2.5 space-y-1.5 max-h-[220px] overflow-y-auto">${garde.details.length ? garde.details.map((x, i) => html`<p key=${i} className="text-[11px] leading-snug"><span className=${"font-mono " + (x.statut === "blocked" ? "text-amberWarn" : "text-rose-600")}>${x.evenement} · ${x.statut === "blocked" ? "bloqué" : "échec"}</span><span className="block text-mutedText">${x.texte}</span></p>`) : html`<p className="text-mutedText">Tous les garde-fous sont passés.</p>`}</div>
      </details></div>`;
  }
  function Inspecteur() {
    const actif = utiliser((e) => e.actif), fil = utiliser((e) => e.fils.find((f) => f.id === e.actif)) || null, dossier = utiliser((e) => e.reglages.dossier);
    const usage = utiliser((e) => (e.sessions[e.actif] ? e.sessions[e.actif].usage : null)), garde = utiliser((e) => (e.sessions[e.actif] ? e.sessions[e.actif].garde : null));
    const [note, setNote] = useState(null); const [coffre, setCoffre] = useState(null);
    const cwd = (fil && fil.cwd) || dossier || "";
    const choisie = utiliser((e) => (e.reglages.ailes || VIDE)[cwd] || "");
    useEffect(() => { let v = true; setCoffre(null); api("/api/memoire/obsidian?cwd=" + encodeURIComponent(cwd) + "&aile=" + encodeURIComponent(choisie)).then((r) => v && setCoffre(r)).catch(() => {}); return () => { v = false; }; }, [cwd, choisie]);
    const aile = coffre && coffre.aile !== "global" ? coffre.aile : "";
    const choisirAile = (a) => regler({ ailes: { ...(etat.reglages.ailes || {}), [cwd]: a } });
    return html`<aside className="w-[320px] flex-shrink-0 bg-surface border-l border-borderSubtle flex flex-col h-full overflow-y-auto">
      <${Reste} /><${Version} /><${Compte} />
      <div className="p-4 space-y-6">
        <${Contexte} usage=${usage} />
        <div className="h-px bg-borderSubtle"></div>
        <div className="space-y-3"><${Titre} droite="3 sources">Mémoire<//>
          <${MemPalace} fil=${actif} cwdAile=${aile} /><${Obsidian} info=${coffre} choisirAile=${choisirAile} ouvrirNote=${setNote} /><${Graphify} cwd=${cwd} />
        </div>
        <div className="h-px bg-borderSubtle"></div>
        <${Gardes} garde=${garde} />
      </div>
      ${note ? html`<${Note} note=${note} fermer=${() => setNote(null)} />` : null}
    </aside>`;
  }

  function App() {
    return html`<div className="flex h-screen w-screen overflow-hidden bg-app"><${Barre} /><${Centre} /><${Inspecteur} /></div>`;
  }
  ReactDOM.createRoot(document.getElementById("racine")).render(html`<${App} />`);
  connecter();
  // Les polices distantes se chargent après le démarrage du chat local.
  for (const href of [
    "https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;450;500;600&display=swap",
    "https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=block",
  ]) {
    const lien = document.createElement("link");
    lien.rel = "stylesheet";
    lien.href = href;
    document.head.append(lien);
  }
})();
