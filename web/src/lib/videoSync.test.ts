import { describe, expect, it } from 'vitest';
import { api } from './api';
import {
  LOCAL_AUDIO_VIDEO_DRIFT_THRESHOLD_SEC,
  LOCAL_AUDIO_VIDEO_SEEK_COOLDOWN_MS,
  SPOTIFY_VIDEO_DRIFT_THRESHOLD_SEC,
  buildKioskVideoKey,
  clampVideoSeekSec,
  planMutedVideoSync,
  planSpotifyVideoSync,
  resolveKioskMediaTargets,
  shouldSeekForDrift,
} from './videoSync';

describe('videoSync helpers', () => {
  it('clamps seek times safely against known media durations', () => {
    expect(clampVideoSeekSec(-5, 180)).toBe(0);
    expect(clampVideoSeekSec(Number.NaN, 180)).toBe(0);
    expect(clampVideoSeekSec(42.5, null)).toBe(42.5);
    expect(clampVideoSeekSec(42.5, 180)).toBe(42.5);
    expect(clampVideoSeekSec(185, 180)).toBeCloseTo(179.9, 5);
    expect(clampVideoSeekSec(5, 0.05)).toBe(0);
  });

  it('seeks only when drift exceeds the configured tolerance threshold', () => {
    expect(SPOTIFY_VIDEO_DRIFT_THRESHOLD_SEC).toBe(2.75);
    expect(LOCAL_AUDIO_VIDEO_DRIFT_THRESHOLD_SEC).toBe(0.6);
    expect(shouldSeekForDrift(10, 10)).toBe(false);
    expect(shouldSeekForDrift(10, 12.5)).toBe(false);
    expect(shouldSeekForDrift(10, 12.75)).toBe(false);
    expect(shouldSeekForDrift(10, 12.8)).toBe(true);
    expect(shouldSeekForDrift(15, 12.1)).toBe(true);
    expect(shouldSeekForDrift(Number.NaN, 12)).toBe(false);

    // Local <audio> -> muted <video> uses tighter 0.6s drift threshold
    expect(shouldSeekForDrift(45.0, 45.4, LOCAL_AUDIO_VIDEO_DRIFT_THRESHOLD_SEC)).toBe(false);
    expect(shouldSeekForDrift(45.0, 45.75, LOCAL_AUDIO_VIDEO_DRIFT_THRESHOLD_SEC)).toBe(true);
  });

  it('plans play/pause and defers seeks until loadedmetadata (readyState >= 1)', () => {
    expect(
      planSpotifyVideoSync({
        readyState: 0,
        currentTime: 0,
        duration: 200,
        mediaPaused: true,
        targetTimeSec: 34,
        targetPaused: false,
      }),
    ).toEqual({
      play: true,
      pause: false,
      seekSec: null,
      deferSeekSec: 34,
    });

    expect(
      planSpotifyVideoSync({
        readyState: 1,
        currentTime: 32.5,
        duration: 200,
        mediaPaused: false,
        targetTimeSec: 34,
        targetPaused: false,
        nowMs: 5000,
        lastSeekAtMs: 0,
      }),
    ).toEqual({
      play: false,
      pause: false,
      seekSec: null,
      deferSeekSec: null,
    });

    expect(
      planSpotifyVideoSync({
        readyState: 2,
        currentTime: 30,
        duration: 200,
        mediaPaused: false,
        targetTimeSec: 34,
        targetPaused: true,
        nowMs: 5000,
        lastSeekAtMs: 0,
      }),
    ).toEqual({
      play: false,
      pause: true,
      seekSec: 34,
      deferSeekSec: null,
    });
  });

  it('skips seeks while already seeking or inside the seek cooldown window', () => {
    expect(
      planSpotifyVideoSync({
        readyState: 3,
        seeking: true,
        currentTime: 10,
        duration: 200,
        mediaPaused: false,
        targetTimeSec: 40,
        targetPaused: false,
        nowMs: 5000,
        lastSeekAtMs: 0,
      }).seekSec,
    ).toBeNull();

    expect(
      planSpotifyVideoSync({
        readyState: 3,
        seeking: false,
        currentTime: 10,
        duration: 200,
        mediaPaused: false,
        targetTimeSec: 40,
        targetPaused: false,
        nowMs: 2000,
        lastSeekAtMs: 1200,
        seekCooldownMs: 1500,
      }).seekSec,
    ).toBeNull();
  });

  it('synchronizes muted <video> smoothly against local <audio> without restarting when a shorter clip ends (#89)', () => {
    // Entering Clipe mid-song at 92.4s while <video> was at 0s -> seeks immediately and plays
    expect(
      planMutedVideoSync({
        readyState: 2,
        currentTime: 0,
        duration: 210,
        mediaPaused: true,
        targetTimeSec: 92.4,
        targetPaused: false,
        driftThresholdSec: LOCAL_AUDIO_VIDEO_DRIFT_THRESHOLD_SEC,
        seekCooldownMs: LOCAL_AUDIO_VIDEO_SEEK_COOLDOWN_MS,
        nowMs: 4000,
        lastSeekAtMs: 0,
      }),
    ).toEqual({
      play: true,
      pause: false,
      seekSec: 92.4,
      deferSeekSec: null,
    });

    // Shorter .video.mp4 (200s) reached natural `ended` while <audio> is at 203s -> stays parked on final frame
    expect(
      planMutedVideoSync({
        readyState: 4,
        ended: true,
        currentTime: 200,
        duration: 200,
        mediaPaused: true,
        targetTimeSec: 203,
        targetPaused: false,
        driftThresholdSec: LOCAL_AUDIO_VIDEO_DRIFT_THRESHOLD_SEC,
      }),
    ).toEqual({
      play: false,
      pause: false,
      seekSec: null,
      deferSeekSec: null,
    });
  });

  it('keeps <audio> as uninterrupted sound master across cached video downloads, stage switches, and errors (#89)', () => {
    // 1. Track starts playing before .video.mp4 finishes downloading in background
    const whileDownloadingVideo = resolveKioskMediaTargets({
      isSpotifyOutput: false,
      hasConfig: true,
      queueId: 42,
      trackId: 'tr-42',
      trackReady: true,
      videoAvailableInCache: false,
      effectiveStageMode: 'cover',
    });
    expect(whileDownloadingVideo).toEqual({
      audioQueueId: 42,
      audioTrackId: 'tr-42',
      videoQueueId: null,
      videoTrackId: null,
      videoMuted: true,
    });

    // 2. .video.mp4 finishes downloading mid-song while on Capa -> <audio> target never changes!
    const afterVideoDownloadedOnCover = resolveKioskMediaTargets({
      isSpotifyOutput: false,
      hasConfig: true,
      queueId: 42,
      trackId: 'tr-42',
      trackReady: true,
      videoAvailableInCache: true,
      effectiveStageMode: 'cover',
    });
    expect(afterVideoDownloadedOnCover.audioQueueId).toBe(whileDownloadingVideo.audioQueueId);
    expect(afterVideoDownloadedOnCover.audioTrackId).toBe(whileDownloadingVideo.audioTrackId);
    expect(afterVideoDownloadedOnCover.videoQueueId).toBeNull();
    expect(afterVideoDownloadedOnCover.videoMuted).toBe(true);

    // 3. Switching Capa -> Letra -> Clipe keeps <audio> identical and attaches muted <video> only on Clipe
    const onLyrics = resolveKioskMediaTargets({
      isSpotifyOutput: false,
      hasConfig: true,
      queueId: 42,
      trackId: 'tr-42',
      trackReady: true,
      videoAvailableInCache: true,
      effectiveStageMode: 'lyrics',
    });
    expect(onLyrics.audioQueueId).toBe(42);
    expect(onLyrics.videoQueueId).toBeNull();

    const onVideoStage = resolveKioskMediaTargets({
      isSpotifyOutput: false,
      hasConfig: true,
      queueId: 42,
      trackId: 'tr-42',
      trackReady: true,
      videoAvailableInCache: true,
      effectiveStageMode: 'video',
    });
    expect(onVideoStage).toEqual({
      audioQueueId: 42,
      audioTrackId: 'tr-42',
      videoQueueId: 42,
      videoTrackId: 'tr-42',
      videoMuted: true,
    });

    // 4. Pending track download (trackReady = false) clears both elements safely (avoids 409 stream skip)
    expect(
      resolveKioskMediaTargets({
        isSpotifyOutput: false,
        hasConfig: true,
        queueId: 43,
        trackId: 'tr-43',
        trackReady: false,
        videoAvailableInCache: true,
        effectiveStageMode: 'video',
      }),
    ).toEqual({
      audioQueueId: null,
      audioTrackId: null,
      videoQueueId: null,
      videoTrackId: null,
      videoMuted: true,
    });

    // 5. Spotify Connect keeps <audio> cleared and drives muted <video> only on Clipe stage
    expect(
      resolveKioskMediaTargets({
        isSpotifyOutput: true,
        hasConfig: true,
        queueId: 42,
        trackId: 'tr-42',
        trackReady: false,
        videoAvailableInCache: true,
        effectiveStageMode: 'video',
      }),
    ).toEqual({
      audioQueueId: null,
      audioTrackId: null,
      videoQueueId: 42,
      videoTrackId: 'tr-42',
      videoMuted: true,
    });
  });

  it('builds distinct video reload keys and cache-busted URLs when youtubeId changes on the same track (#151)', () => {
    const keyBefore = buildKioskVideoKey(42, 'tr-42', 'ytOld111111');
    const keyAfter = buildKioskVideoKey(42, 'tr-42', 'ytNew222222');
    expect(keyBefore).toBe('42:tr-42:ytOld111111');
    expect(keyAfter).toBe('42:tr-42:ytNew222222');
    expect(keyBefore).not.toBe(keyAfter);
    expect(buildKioskVideoKey(null, 'tr-42', 'ytNew222222')).toBeNull();

    expect(api.videoUrl('tr-42', 'ytOld111111')).toBe('/api/tracks/tr-42/video?v=ytOld111111');
    expect(api.videoUrl('tr-42', 'ytNew222222')).toBe('/api/tracks/tr-42/video?v=ytNew222222');
    expect(api.videoUrl('tr-42')).toBe('/api/tracks/tr-42/video');
  });

  it('mantém comportamento idêntico ao pré-#163 quando Rádio local está desligado e rejeita trackId vazio (#175)', () => {
    // trackId vazio sem visual independente não carrega nada
    expect(
      resolveKioskMediaTargets({
        isSpotifyOutput: false,
        hasConfig: true,
        queueId: 42,
        trackId: '',
        trackReady: true,
        videoAvailableInCache: true,
        effectiveStageMode: 'video',
      }),
    ).toEqual({
      audioQueueId: null,
      audioTrackId: null,
      videoQueueId: null,
      videoTrackId: null,
      videoMuted: true,
    });

    // Modo desligado (visualQueueId/visualTrackId undefined) + áudio não pronto -> vídeo NÃO carrega
    expect(
      resolveKioskMediaTargets({
        isSpotifyOutput: false,
        hasConfig: true,
        queueId: 42,
        trackId: 'tr-42',
        trackReady: false,
        visualQueueId: undefined,
        visualTrackId: undefined,
        videoAvailableInCache: true,
        effectiveStageMode: 'video',
      }),
    ).toEqual({
      audioQueueId: null,
      audioTrackId: null,
      videoQueueId: null,
      videoTrackId: null,
      videoMuted: true,
    });

    // Rádio local ativo com visual atrasado independente -> mantém vídeo da faixa anterior mesmo se a atual ainda não estiver pronta
    expect(
      resolveKioskMediaTargets({
        isSpotifyOutput: false,
        hasConfig: true,
        queueId: 43,
        trackId: 'tr-43',
        trackReady: false,
        visualQueueId: 42,
        visualTrackId: 'tr-42',
        videoAvailableInCache: true,
        effectiveStageMode: 'video',
      }),
    ).toEqual({
      audioQueueId: null,
      audioTrackId: null,
      videoQueueId: 42,
      videoTrackId: 'tr-42',
      videoMuted: true,
    });
  });
});
