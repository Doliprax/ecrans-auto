/*
 * Plugin perso : retient la position et la taille de la fenêtre principale de Discord.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app, type BrowserWindow, type Rectangle, screen } from "electron";
import { createHash } from "crypto";
import { readFileSync, renameSync, writeFileSync } from "fs";
import { join } from "path";

// Discord n'enregistre sa position qu'en se fermant proprement : on la note à chaque déplacement, dans notre propre fichier
const FICHIER = join(app.getPath("userData"), "ecransauto-fenetre.json");

function surUnEcran(b: Rectangle) {
    return screen.getAllDisplays().some(({ workArea: e }) =>
        b.x < e.x + e.width - 50 && b.x + b.width > e.x + 50 && b.y < e.y + e.height - 50 && b.y + b.height > e.y + 50);
}

function suivre(win: BrowserWindow) {
    try {
        const b: Rectangle = JSON.parse(readFileSync(FICHIER, "utf8"));
        // un écran débranché depuis : on laisse Discord choisir plutôt que d'ouvrir hors champ
        if ([b.x, b.y, b.width, b.height].every(Number.isFinite) && surUnEcran(b)) win.setBounds(b);
    } catch { /* premier lancement : pas encore de position notée */ }

    let attente: NodeJS.Timeout | undefined;
    const noter = () => {
        clearTimeout(attente);
        attente = setTimeout(() => {
            if (win.isDestroyed() || win.isMinimized() || win.isMaximized() || win.isFullScreen()) return;
            try { writeFileSync(FICHIER, JSON.stringify(win.getBounds())); } catch (e) { console.error("EcransAuto : position non enregistrée", e); }
        }, 500);
    };
    win.on("move", noter);
    win.on("resize", noter);
}

let suivie = false;
app.on("browser-window-created", (_, win) => {
    win.webContents.on("did-finish-load", () => {
        // la fenêtre principale est la seule à charger l'appli web ; l'écran de démarrage et les fenêtres séparées n'y passent pas
        if (suivie || !/^https:\/\/([a-z]+\.)?discord\.com\/(app|channels|login)/.test(win.webContents.getURL())) return;
        suivie = true;
        suivre(win);
    });
});

// Mise à jour automatique : le dossier « equicord » publié sur GitHub (publier.ps1). Vide = désactivée.
const DEPOT = "https://raw.githubusercontent.com/Doliprax/ecrans-auto/main";

async function mettreAJour() {
    if (!DEPOT) return;
    let locale = 0;
    try { locale = JSON.parse(readFileSync(join(__dirname, "version.json"), "utf8")).version; } catch { /* installé avant les mises à jour */ }

    const texte = await (await fetch(`${DEPOT}/version.json`, { cache: "no-store" })).text();
    const { version, fichiers }: { version: number; fichiers: Record<string, string>; } = JSON.parse(texte);
    // jamais de retour en arrière : chez celui qui publie, la version locale peut être plus récente
    if (!(version > locale)) return;

    const noms = Object.keys(fichiers);
    if (noms.some(n => !/^[\w-]+\.(js|css)$/.test(n))) throw new Error("nom de fichier inattendu");
    for (const nom of noms) {
        const r = await fetch(`${DEPOT}/${nom}`, { cache: "no-store" });
        if (!r.ok) throw new Error(`${nom} : ${r.status}`);
        const contenu = Buffer.from(await r.arrayBuffer());
        if (createHash("sha256").update(contenu).digest("hex") !== fichiers[nom]) throw new Error(`${nom} : téléchargement abîmé`);
        writeFileSync(join(__dirname, nom + ".maj"), contenu);
    }
    // tout est téléchargé et vérifié : on remplace seulement maintenant, effet au prochain démarrage de Discord
    for (const nom of noms) renameSync(join(__dirname, nom + ".maj"), join(__dirname, nom));
    writeFileSync(join(__dirname, "version.json"), texte);
    console.log("EcransAuto : mise à jour", version, "installée, active au prochain démarrage");
}

app.whenReady().then(() => mettreAJour().catch(e => console.error("EcransAuto : mise à jour impossible", e)));