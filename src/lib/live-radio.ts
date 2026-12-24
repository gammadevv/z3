import type { Song } from './schema';

export const ANOMALY_FM_URL = 'https://anomaly.fm/';
export const ANOMALY_FM_STREAM = ANOMALY_FM_URL + 'radio';
export const ANOMALY_FM_TRACK_ID = 'live:anomaly-fm';

export function isLiveRadio(id: string | null | undefined): boolean {
    return id === ANOMALY_FM_TRACK_ID;
}

export function anomalyFmTrack(): Song {
    return {
        id: ANOMALY_FM_TRACK_ID,
        title: 'Anomaly FM',
        artists: [],
        album: null,
        thumbnails: [],
        duration: 0,
        lyrics: null,
        isDownloaded: false,
    };
}

export function anomalyFmStatus(status: unknown): string | null {
    if (!status || typeof status !== 'object' || !('live' in status) || typeof status.live !== 'boolean') return null;
    if ('humans' in status && typeof status.humans === 'number' && status.humans > 0) return 'On air';
    if ('rerun' in status && typeof status.rerun === 'string' && status.rerun.trim()) {
        return 'Rerun · ' + status.rerun.trim().slice(0, 150);
    }
    return status.live ? 'Intermission' : 'Off air';
}
