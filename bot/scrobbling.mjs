import { BotError } from './wayship.mjs';

export const periods = {
    week: { name: 'last week', listenbrainz: 'week' },
    month: { name: 'last month', listenbrainz: 'month' },
    year: { name: 'last year', listenbrainz: 'year' },
    all: { name: 'all time', listenbrainz: 'all_time' },
};

export function listenBrainzProfileUrl(username) {
    return `https://listenbrainz.org/user/${encodeURIComponent(username)}/`;
}

const appAgent = 'ZetaDiscord/0.1 (https://github.com/zeta-zx/z3)';
const list = (items) => Array.isArray(items) ? items : items ? [items] : [];

export function scrobbling(fetcher = fetch) {
    async function listenbrainz(route) {
        const response = await fetcher(`https://api.listenbrainz.org/1${route}`, {
            signal: AbortSignal.timeout(6500),
            headers: { 'User-Agent': appAgent },
        }).catch(() => { throw new BotError('Could not reach ListenBrainz. Try again in a moment.'); });

        if (response.status === 204) return {};
        const data = await response.json().catch(() => ({}));
        if (response.status === 404 || response.status === 403 || data.error === 'User not found') {
            throw new BotError('That ListenBrainz profile could not be read. Check the username and profile privacy.');
        }
        if (!response.ok || data.error) throw new BotError('ListenBrainz could not complete this request.');
        return data;
    }

    async function verify(username) {
        const data = await listenbrainz(`/user/${encodeURIComponent(username)}/listen-count`);
        if (typeof data.payload?.count !== 'number') throw new BotError('That ListenBrainz profile could not be read.');
        return username;
    }

    async function recent(username, limit = 5, includeLive = false) {
        const path = `/user/${encodeURIComponent(username)}`;
        const [history, active] = await Promise.all([
            listenbrainz(`${path}/listens?count=${limit}`),
            includeLive ? listenbrainz(`${path}/playing-now`).catch(() => null) : null,
        ]);
        const result = [
            ...list(active?.payload?.listens).map((track) => listenBrainzTrack(track, true)),
            ...list(history.payload?.listens).map((track) => listenBrainzTrack(track, false)),
        ];
        return result.filter((track) => track.title);
    }

    async function top(username, kind, period, limit = 5) {
        const endpoint = kind === 'tracks' ? 'recordings' : 'artists';
        const path = `/stats/user/${encodeURIComponent(username)}/${endpoint}`;
        const data = await listenbrainz(`${path}?count=${limit}&range=${periods[period].listenbrainz}`);
        return list(data.payload?.[endpoint]).map((item) => ({
            title: kind === 'tracks' ? item.track_name : item.artist_name,
            artist: kind === 'tracks' ? item.artist_name : undefined,
            count: item.listen_count,
        }));
    }

    return { verify, recent, top };
}

function listenBrainzTrack(track, playing) {
    const metadata = track.track_metadata;
    const album = metadata?.release_name;
    const cover = metadata?.mbid_mapping;
    const coverUrl = Number.isSafeInteger(cover?.caa_id) && cover.caa_id > 0 &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(cover.caa_release_mbid ?? '')
        ? `https://coverartarchive.org/release/${cover.caa_release_mbid}/${cover.caa_id}-250.jpg` : undefined;
    return {
        title: metadata?.track_name,
        artist: metadata?.artist_name,
        time: track.listened_at ?? 0,
        playing,
        ...(album && { album }),
        ...(coverUrl && { coverUrl }),
    };
}
