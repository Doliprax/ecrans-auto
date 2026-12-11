/*
 * Plugin perso : affiche tout seul les partages d'écran du salon vocal.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { HeaderBarButton } from "@api/HeaderBar";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { openPluginModal } from "@components/settings/tabs";
import partageInstantane from "@equicordplugins/instantScreenshare";
import { settings as partageAuto } from "@equicordplugins/instantScreenshare/utils";
import { IS_WINDOWS } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { findByCodeLazy } from "@webpack";
import { ApplicationStreamingStore, ChannelActions, ChannelRTCStore, ChannelStore, FluxDispatcher, MediaEngineStore, PopoutWindowStore, SearchableSelect, SelectedChannelStore, Tooltip, useEffect, UserStore, useState } from "@webpack/common";

const listerSources: (moteur: unknown, windows: boolean, types: string[], x: null) => Promise<{ id: string; name: string; }[] | undefined> = findByCodeLazy("desktop sources");

function ReglagePartageAuto() {
    const { toolboxManagement: actif, streamMedia } = partageAuto.use(["toolboxManagement", "streamMedia"]);
    const [sources, setSources] = useState<{ id: string; name: string; }[]>([]);

    useEffect(() => {
        listerSources(MediaEngineStore.getMediaEngine(), IS_WINDOWS, ["screen", "window"], null).then(s => setSources(s ?? []));
    }, []);

    return (
        <section>
            <FormSwitch
                title="Partager mon écran automatiquement quand je rejoins un vocal"
                description="Tu peux aussi l'activer ou le désactiver avec le bouton en forme d'écran, tout en haut à droite de Discord."
                value={actif}
                onChange={v => { partageAuto.store.toolboxManagement = v; }}
            />
            <Heading>Ce qui sera partagé</Heading>
            <Paragraph>Un écran entier ou une appli déjà ouverte. Si l'appli choisie est fermée au moment de rejoindre, c'est ton écran principal qui est partagé.</Paragraph>
            <SearchableSelect
                placeholder="Choisis un écran ou une appli"
                maxVisibleItems={6}
                options={sources.map(s => ({ label: `${s.id.startsWith("screen") ? "Écran" : "Appli"} : ${s.name}`, value: s.id }))}
                value={streamMedia}
                onChange={v => { partageAuto.store.streamMedia = v; }}
                closeOnSelect
            />
        </section>
    );
}

const settings = definePluginSettings({
    partageAuto: {
        type: OptionType.COMPONENT,
        component: ReglagePartageAuto
    },
    regarder: {
        type: OptionType.BOOLEAN,
        description: "Regarder automatiquement chaque partage d'écran du salon vocal",
        default: true
    },
    fenetre: {
        type: OptionType.BOOLEAN,
        description: "Ouvrir la fenêtre séparée quand quelqu'un partage son écran",
        default: false
    },
    cacherSansVideo: {
        type: OptionType.BOOLEAN,
        description: "Cacher les participants sans vidéo tant que quelqu'un partage son écran, les réafficher quand il n'y a plus de partage",
        default: true
    },
    cacherBande: {
        type: OptionType.BOOLEAN,
        description: "Replier par défaut la bande des membres sous le partage affiché en grand",
        default: true
    },
    cacherMonPartage: {
        type: OptionType.BOOLEAN,
        description: "Cacher par défaut mon propre partage d'écran, et ne jamais l'afficher en grand quand quelqu'un d'autre partage",
        default: true
    },
    zoneAppel: {
        type: OptionType.SELECT,
        description: "Zone d'appel au-dessus d'une conversation quand le lecteur est dans la fenêtre séparée",
        options: [
            { label: "Cachée complètement", value: "cachee", default: true },
            { label: "Réduite à une bande avec les boutons", value: "bande" },
            { label: "Normale (grand rectangle noir)", value: "normale" }
        ],
        onChange: v => { document.body.dataset.ecransZone = v; }
    },
    reconnecter: {
        type: OptionType.BOOLEAN,
        description: "Revenir tout seul dans le dernier salon vocal ou appel privé quand Discord redémarre (pas si tu avais raccroché toi-même)",
        default: true
    },
    dernierVocal: {
        type: OptionType.STRING,
        description: "",
        default: "",
        hidden: true
    },
    partageAutoRegle: {
        type: OptionType.BOOLEAN,
        description: "",
        default: false,
        hidden: true
    }
});

const POPOUT = "DISCORD_CHANNEL_CALL_POPOUT";

const mettreDevant: (cle: string) => void = findByCodeLazy(".closed||(", ".isPlatformEmbedded?");

// clic sur la zone d'appel réduite (lecteur ouvert dans la fenêtre séparée) : on ramène cette fenêtre devant
function clicZoneNoire(e: MouseEvent) {
    if (!(e.target instanceof HTMLElement) || !PopoutWindowStore.getWindowOpen(POPOUT)) return;
    if (!e.target.closest('[class*="poppedOut_"]') || e.target.closest("button, a, input, [role=button]")) return;
    mettreDevant(POPOUT);
}

let salon: string | undefined;
// dernier état imposé : on ne redispatche qu'au changement, pour te laisser la main entre deux
let caches: boolean | undefined;
// partages déjà lancés une fois : si tu en fermes un à la main, il ne revient pas
const vus = new Set<string>();
// vocal où tu étais à la fermeture de Discord, lu au démarrage avant que quoi que ce soit ne l'efface
let aRejoindre = "";
let oubli: ReturnType<typeof setTimeout> | undefined;

function retenirVocal({ channelId }: { channelId: string | null; }) {
    clearTimeout(oubli);
    if (channelId) settings.store.dernierVocal = channelId;
    // raccrocher efface le salon retenu, mais pas tout de suite : si c'est Discord qui se ferme, le délai n'arrive jamais au bout
    else oubli = setTimeout(() => { settings.store.dernierVocal = ""; }, 5000);
    plusTard();
}

function revenirAuVocal() {
    const id = aRejoindre;
    aRejoindre = "";
    if (!id || !settings.store.reconnecter) return;
    setTimeout(() => {
        const salonRetenu = ChannelStore.getChannel(id);
        if (!salonRetenu || SelectedChannelStore.getVoiceChannelId()) return;
        ChannelActions.selectVoiceChannel(id);
        // juste après le démarrage, le partage automatique d'InstantScreenshare part trop tôt et échoue en silence : on le relance une fois la connexion vocale établie
        setTimeout(() => {
            const { toolboxManagement, instantScreenshare } = partageAuto.store;
            if (!toolboxManagement || !instantScreenshare) return;
            if (SelectedChannelStore.getVoiceChannelId() !== id || ApplicationStreamingStore.getCurrentUserActiveStream()) return;
            partageInstantane.autoStartStream();
        }, 6000);
    }, 3000);
}

export function cleDuStream(s: { streamType: string; guildId?: string | null; channelId: string; ownerId: string; }) {
    return s.streamType === "guild"
        ? `guild:${s.guildId}:${s.channelId}:${s.ownerId}`
        : `call:${s.channelId}:${s.ownerId}`;
}

function verifier() {
    const id = SelectedChannelStore.getVoiceChannelId();

    if (id !== salon) {
        salon = id;
        vus.clear();
        caches = undefined;
        if (!id) return;
        if (settings.store.cacherMonPartage)
            FluxDispatcher.dispatch({ type: "STREAM_UPDATE_SELF_HIDDEN", channelId: id, selfStreamHidden: true });
        if (settings.store.cacherBande)
            FluxDispatcher.dispatch({ type: "CHANNEL_RTC_UPDATE_PARTICIPANTS_OPEN", channelId: id, participantsOpen: false });
    }
    if (!id) return;

    const moi = UserStore.getCurrentUser().id;
    const cles = ApplicationStreamingStore.getAllApplicationStreamsForChannel(id)
        .filter(s => s.ownerId !== moi)
        .map(cleDuStream);

    const partage = cles.length > 0;
    if (settings.store.cacherSansVideo && partage !== caches) {
        caches = partage;
        FluxDispatcher.dispatch({ type: "CHANNEL_RTC_UPDATE_VOICE_PARTICIPANTS_HIDDEN", channelId: id, voiceParticipantsHidden: partage });
    }

    // Discord met ton propre partage en grand quand tu le lances : on rend la place à celui des autres
    const enGrand = ChannelRTCStore.getSelectedParticipantId(id);
    if (settings.store.cacherMonPartage && partage && enGrand?.includes(":") && enGrand.endsWith(`:${moi}`))
        FluxDispatcher.dispatch({ type: "CHANNEL_RTC_SELECT_PARTICIPANT", channelId: id, id: cles.length === 1 ? cles[0] : null });

    for (const cle of vus) if (!cles.includes(cle)) vus.delete(cle);

    const nouveaux = cles.filter(cle => !vus.has(cle));
    if (!nouveaux.length) return;
    nouveaux.forEach(cle => vus.add(cle));

    if (settings.store.regarder) {
        const actifs = ApplicationStreamingStore.getAllActiveStreamsForChannel(id).map(cleDuStream);
        for (const cle of nouveaux)
            if (!actifs.includes(cle))
                FluxDispatcher.dispatch({ type: "STREAM_WATCH", streamKey: cle, allowMultiple: true });
    }

    if (settings.store.fenetre && !PopoutWindowStore.getWindowOpen(POPOUT))
        FluxDispatcher.dispatch({ type: "CHANNEL_CALL_POPOUT_WINDOW_OPEN", channel: ChannelStore.getChannel(id) });
}

// hors du dispatch en cours : Discord interdit d'en lancer un autre dedans, et ses stores doivent d'abord se mettre à jour
const plusTard = () => { setTimeout(verifier, 300); };

function IconeEcran({ className, barre, ...reste }: { className?: string; barre?: boolean; }) {
    return (
        <svg className={className} width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...reste}>
            <path d="M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6v2h3v2H7v-2h3v-2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 2v9h16V6H4Z" />
            {barre && <path d="M3 2 22 21l-1.4 1.4L1.6 3.4Z" />}
        </svg>
    );
}

const IconeEcranBarre = (props: { className?: string; }) => <IconeEcran {...props} barre />;

function texteBouton(actif: boolean) {
    return `Partage d'écran automatique en rejoignant un vocal : ${actif ? "activé" : "désactivé"} (clic droit pour choisir l'écran ou l'appli)`;
}

const choisirSource = () => openPluginModal(Vencord.Plugins.plugins.EcransAuto);

function BoutonDuHaut() {
    const { toolboxManagement: actif } = partageAuto.use(["toolboxManagement"]);
    return (
        <HeaderBarButton
            icon={actif ? IconeEcran : IconeEcranBarre}
            tooltip={texteBouton(actif)}
            aria-label={texteBouton(actif)}
            selected={actif}
            onClick={() => { partageAuto.store.toolboxManagement = !actif; }}
            onContextMenu={choisirSource}
        />
    );
}

function BoutonRangee() {
    const { toolboxManagement: actif } = partageAuto.use(["toolboxManagement"]);
    return (
        <Tooltip text={texteBouton(actif)}>
            {infobulle => <div {...infobulle} style={{ flex: "1 1 0", minWidth: 0 }}><Button
                variant={actif ? "positive" : "secondary"}
                size="small"
                style={{ width: "100%", minWidth: 0 }}
                aria-label={texteBouton(actif)}
                aria-pressed={actif}
                onClick={() => { partageAuto.store.toolboxManagement = !actif; }}
                onContextMenu={choisirSource}
            >
                <IconeEcran barre={!actif} />
            </Button></div>}
        </Tooltip>
    );
}

export default definePlugin({
    name: "EcransAuto",
    description: "Affiche automatiquement les partages d'écran du salon vocal dans la fenêtre séparée, cache les participants sans vidéo et ton propre partage, et ajoute un bouton pour partager ton écran tout seul en rejoignant un vocal",
    authors: [{ name: "rapmatt", id: 0n }],
    enabledByDefault: true,
    dependencies: ["InstantScreenshare", "HeaderBarAPI"],
    headerBarButton: {
        icon: IconeEcran,
        render: () => <BoutonDuHaut />
    },
    settings,
    patches: [
        {
            // rangée caméra / partage / activité / soundboard du panneau vocal : notre bouton prend la place du soundboard (un 5e bouton fait disparaître les icônes)
            find: '"krisp-popout"',
            replacement: {
                match: /(enableActivities:\i\}\),)\(0,\i\.\i\)\(\i\)\?\(0,\i\.jsx\)\(\i,\{channel:\i,focusProps:\i\}\):null\]/,
                replace: "$1$self.boutonRangee()]"
            }
        }
    ],
    boutonRangee: () => <ErrorBoundary noop><BoutonRangee /></ErrorBoundary>,
    flux: {
        VOICE_STATE_UPDATES: plusTard,
        VOICE_CHANNEL_SELECT: retenirVocal,
        CONNECTION_OPEN: revenirAuVocal,
        STREAM_CREATE: plusTard,
        STREAM_DELETE: plusTard
    },
    start() {
        aRejoindre = settings.store.dernierVocal;
        document.addEventListener("click", clicZoneNoire, true);
        document.body.dataset.ecransZone = settings.store.zoneAppel;
        // si Discord était déjà connecté quand le plugin démarre, CONNECTION_OPEN est déjà passé
        if (UserStore.getCurrentUser()) revenirAuVocal();
        // InstantScreenshare est actif d'office : sans ça, tout le monde partagerait son écran sans l'avoir demandé
        if (!settings.store.partageAutoRegle) {
            partageAuto.store.toolboxManagement = false;
            settings.store.partageAutoRegle = true;
        }
        plusTard();
    },
    stop() {
        document.removeEventListener("click", clicZoneNoire, true);
        delete document.body.dataset.ecransZone;
        salon = undefined;
        caches = undefined;
        vus.clear();
    }
});
