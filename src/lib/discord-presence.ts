import type { SetActivity } from '@xhayper/discord-rpc';

const text = (value: string) => value.trim().slice(0, 128);

export function listeningActivity(input: {
    title: string; artist: string; album?: string; cover?: string;
    duration: number; position: number; now: number; live?: boolean;
}): SetActivity {
    const { duration, now, live } = input;
    const position = Number.isFinite(input.position) ? Math.max(0, Math.min(duration, input.position)) : 0;
    const timed = !live && Number.isFinite(duration) && duration > 0 && Number.isFinite(now);
    const art = input.cover && /^https:\/\//i.test(input.cover) ? input.cover : undefined;
    return {
        type: 2,
        name: 'Zeta',
        statusDisplayType: 0, // Name → Listening to Zeta
        details: text(input.title) || 'Unknown track',
        state: text(input.artist) || (live ? 'Live radio' : 'Unknown artist'),
        ...(timed ? {
            startTimestamp: Math.round(now - position * 1000),
            endTimestamp: Math.round(now + (duration - position) * 1000),
        } : {}),
        largeImageKey: art || 'zeta',
        ...(art ? { largeImageUrl: art } : {}),
        largeImageText: text(input.album || input.title) || 'Zeta',
    };
}
