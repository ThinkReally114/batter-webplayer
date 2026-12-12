// ==UserScript==
// @name        batter-webplayer
// @namespace    local.netease.batter-webplayer
// @version      0.1.1
// @description  优化网易云的webplayer全屏歌词动效
// @match        https://music.163.com/st/webplayer*
// @run-at       document-idle
// @grant        none
// @noframes
// @license      AGPL3
// ==/UserScript==

(() => {
  'use strict';

  const ID = 'batter-webplayer';
  const KEY = 'batter-webplayer-settings-v1';
  const BLOCKING_DIALOG = '.cmd-modal-content, .cmd-sidesheet-inner, [role="dialog"][aria-modal="true"], [role="alertdialog"]';
  if (document.getElementById(ID)) return;

  const defaults = { enabled: true, motion: true, blur: true, translation: true, hideLyrics: false, font: 34, shade: 38 };
  const modes = {
    playOrder: { label: '顺序播放', icon: 'order' },
    playCycle: { label: '列表循环', icon: 'repeat' },
    playOneCycle: { label: '单曲循环', icon: 'repeatOne' },
    playRandom: { label: '随机播放', icon: 'shuffle' },
    playAi: { label: '心动模式', icon: 'heart' },
    playFm: { label: '私人漫游', icon: 'repeat' },
  };
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const text = (element) => element?.textContent?.trim() || '';
  const timeLabel = (seconds) => {
    const value = Math.max(0, Math.floor(finite(seconds)));
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  };
  const imageURL = (value) => {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
      const url = new URL(value, location.href);
      if (!/^https?:$/.test(url.protocol)) return '';
      if (!/(^|\.)(music\.126\.net|music\.163\.com|music\.127\.net)$/.test(url.hostname)) return '';
      url.protocol = 'https:';
      url.searchParams.delete('param');
      url.searchParams.set('param', '1024y1024');
      return url.href;
    } catch {
      return '';
    }
  };
  let settings = { ...defaults };
  try {
    const current = localStorage.getItem(KEY);
    const legacy = current === null ? localStorage.getItem('nqz-visual-settings-v1') : null;
    const saved = JSON.parse(current ?? legacy ?? '{}');
    for (const key of ['enabled', 'motion', 'blur', 'translation', 'hideLyrics']) {
      if (typeof saved[key] === 'boolean') settings[key] = saved[key];
    }
    settings.font = clamp(finite(saved.font, defaults.font), 24, 52);
    settings.shade = clamp(finite(saved.shade, defaults.shade), 20, 70);
    if (current === null && legacy !== null) localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {}
  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch {}
  };
  const parseYrc = (source) => {
    if (typeof source !== 'string' || source.length > 2000000) return [];
    const result = [];
    for (const record of source.split(/\r?\n|\r/)) {
      const header = /^\s*\[(\d+),(\d+)\]/.exec(record);
      if (!header) continue;
      const time = Number(header[1]) / 1000;
      const end = time + Number(header[2]) / 1000;
      if (!Number.isFinite(time) || !Number.isFinite(end)) continue;
      const body = record.slice(header[0].length);
      const tokens = Array.from(body.matchAll(/\((\d+),(\d+),\d+\)([\s\S]*?)(?=\(\d+,\d+,\d+\)|$)/g));
      if (tokens.length > 512) continue;
      const words = tokens.map((token) => ({
        start: Number(token[1]) / 1000,
        end: (Number(token[1]) + Number(token[2])) / 1000,
        text: token[3],
      }));
      for (let index = 0; index < words.length - 1; index++) {
        if (/[a-zA-Z]$/.test(words[index].text) && /^[a-zA-Z]/.test(words[index + 1].text)) words[index].text += ' ';
      }
      const main = (words.length ? words.map((word) => word.text).join('') : body).trim();
      if (!main) continue;
      const valid = words.length > 0 && words.length <= 512 && !body.slice(0, tokens[0].index).trim()
        && words.every((word, index) => Number.isFinite(word.end) && word.start >= time
          && word.start <= end && word.end <= end + 1 && (!index || word.start >= words[index - 1].start));
      result.push({ time, end: valid ? Math.max(end, ...words.map((word) => word.end)) : end, main, words: valid ? words : [] });
      if (result.length > 5000) return [];
    }
    return result.sort((a, b) => a.time - b.time);
  };
  const parseTimedText = (source) => {
    if (typeof source !== 'string' || source.length > 2000000) return [];
    const yrc = parseYrc(source);
    if (yrc.length) return yrc.map((line) => ({ time: line.time, lyric: line.main }));
    const result = [];
    for (const record of source.split(/\r?\n|\r/)) {
      const lyric = record.replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, '').trim();
      for (const stamp of record.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)) {
        result.push({ time: Number(stamp[1]) * 60 + Number(stamp[2].replace(':', '.')), lyric });
      }
    }
    return result.sort((a, b) => a.time - b.time);
  };
  const matchingSubtitle = (captions, time, tolerance = .5) => {
    let best = null;
    let distance = tolerance;
    for (const caption of captions || []) {
      const delta = Math.abs(finite(caption.time, Infinity) - time);
      if (delta <= distance) { best = caption; distance = delta; }
      if (finite(caption.time, Infinity) > time + tolerance) break;
    }
    return typeof best?.lyric === 'string' ? best.lyric : '';
  };

  class LyricSpring {
    constructor(position) {
      this.position = position;
      this.velocity = 0;
      this.target = position;
      this.stiffness = 90;
      this.damping = 15;
      this.pending = null;
      this.rendered = '';
    }

    snap(position) {
      this.position = position;
      this.target = position;
      this.velocity = 0;
      this.pending = null;
    }

    move(target, delay, stiffness, damping) {
      if ((this.pending?.target ?? this.target) === target) return;
      if (this.pending) delay = Math.min(delay, this.pending.delay);
      this.pending = { target, delay, stiffness, damping };
    }

    integrate(seconds) {
      if (seconds <= 0) return;
      const frequency = Math.sqrt(this.stiffness / .9);
      const decay = Math.min(this.damping / 1.8, frequency);
      const displacement = this.position - this.target;
      const velocity = this.velocity;
      const envelope = Math.exp(-decay * seconds);
      const oscillation = Math.sqrt(Math.max(0, frequency * frequency - decay * decay));
      if (oscillation < .0001) {
        const slope = velocity + frequency * displacement;
        this.position = this.target + (displacement + slope * seconds) * envelope;
        this.velocity = (velocity - frequency * slope * seconds) * envelope;
      } else {
        const sine = Math.sin(oscillation * seconds);
        const cosine = Math.cos(oscillation * seconds);
        const slope = (velocity + decay * displacement) / oscillation;
        const offset = displacement * cosine + slope * sine;
        this.position = this.target + offset * envelope;
        this.velocity = (oscillation * (-displacement * sine + slope * cosine) - decay * offset) * envelope;
      }
      if (Math.abs(this.position - this.target) < .02 && Math.abs(this.velocity) < .05) {
        this.position = this.target;
        this.velocity = 0;
      }
    }

    advance(seconds) {
      if (this.pending) {
        const waiting = Math.min(seconds, this.pending.delay);
        this.integrate(waiting);
        seconds -= waiting;
        this.pending.delay -= waiting;
        if (this.pending.delay <= .00001) {
          const next = this.pending;
          this.target = next.target;
          this.stiffness = next.stiffness;
          this.damping = next.damping;
          this.pending = null;
        }
      }
      this.integrate(seconds);
      return Boolean(this.pending || this.velocity !== 0 || this.position !== this.target);
    }
  }

  class NativePlayer {
    constructor() {
      this.store = null;
      this.lastStoreSearch = -Infinity;
      this.page = null;
      this.storeRoot = null;
      this.controls = null;
      this.wordCache = null;
      this.captionCache = null;
    }

    findPage() {
      if (this.page?.isConnected) return this.page;
      this.page = document.querySelector('[class*="VinylPageContainer_"]')
        || document.getElementById('page_pc_songplay');
      return this.page;
    }

    isOpen() {
      const page = this.findPage();
      const pageState = this.state()['page:vinylPage']?.pageState;
      if (pageState === 'closing') return false;
      if (page && (pageState === 'opening' || pageState === 'opened')) {
        return true;
      }
      if (!page) return false;
      if (page.hidden || page.style.display === 'none') return false;
      if (page.style.display === 'unset') return true;
      if (pageState === 'closed') return false;
      const rect = page.getBoundingClientRect();
      const style = getComputedStyle(page);
      return style.display !== 'none' && style.visibility !== 'hidden'
        && Number(style.opacity) > 0 && rect.width > 200
        && rect.top < innerHeight && rect.bottom > 0 && rect.height > innerHeight * .5;
    }

    state() {
      try {
        if (this.store && this.storeRoot !== document.getElementById('root')) {
          this.store = null;
          this.lastStoreSearch = -Infinity;
        }
        if (this.store) return this.store.getState();
        if (performance.now() - this.lastStoreSearch < 250) return {};
        this.lastStoreSearch = performance.now();
        const root = document.getElementById('root');
        if (!root) return {};
        const keys = Object.keys(root).filter((item) => /^__react(Container|Fiber|InternalInstance)\$/.test(item));
        const roots = [root._reactRootContainer, ...keys.map((key) => root[key])];
        const queue = roots.map((item) => item?._internalRoot?.current || item?.current || item);
        const seen = new Set();
        for (let i = 0; i < queue.length && i < 1500; i++) {
          const fiber = queue[i];
          if (!fiber || typeof fiber !== 'object' || seen.has(fiber)) continue;
          seen.add(fiber);
          const props = fiber.memoizedProps;
          for (const candidate of [props?.store, props?.value?.store]) {
            if (typeof candidate?.getState !== 'function') continue;
            const state = candidate.getState();
            if (state?.playing) {
              this.store = candidate;
              this.storeRoot = root;
              return state;
            }
          }
          for (const next of [fiber.child, fiber.sibling, fiber.return, fiber.stateNode?.current]) {
            if (next && !seen.has(next)) queue.push(next);
          }
        }
      } catch {
        this.store = null;
      }
      return {};
    }

    scopes() {
      return Array.from(new Set([this.page?.querySelector('.page-footer'), this.page,
        ...document.querySelectorAll('footer, #page_pc_mini_bar')].filter(Boolean)));
    }

    label(element) {
      return [element?.getAttribute('aria-label'), element?.getAttribute('title'),
        ...Array.from(element?.querySelectorAll('[title], svg title') || [], (node) => node.getAttribute('title') || text(node)),
      ].filter(Boolean).join(' ');
    }

    enabled(element) {
      return Boolean(element && !element.disabled && element.getAttribute('aria-disabled') !== 'true'
        && !element.closest('[aria-disabled="true"]'));
    }

    visible(element) {
      if (!element?.getClientRects().length) return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0;
    }

    control(action) {
      if (this.controls?.has(action)) return this.controls.get(action);
      const element = this.findControl(action);
      this.controls?.set(action, element);
      return element;
    }

    findControl(action) {
      const selectors = {
        play: '#btn_pc_minibar_play',
        prev: '[data-log*="btn_pc_previous"]',
        next: '[data-log*="btn_pc_next"]',
        like: '[data-log*="btn_pc_like"]',
        collect: '[data-log*="btn_pc_add"]:not([data-log*="btn_pc_addall"])',
        mode: '[data-log*="btn_pc_playmode"]',
        mute: '[data-log*="btn_pc_minibar_volume"]',
        close: '.page-header .close button, .page-header .left > button',
        translate: '.lyric-operator [title="翻译歌词"]',
        roman: '.lyric-operator [title="音译歌词"]',
      };
      if (!selectors[action]) return null;
      const labels = {
        play: /^(播放|暂停)/, prev: /^上一首/, next: /^下一首/,
        like: /^(喜欢|取消喜欢)/, collect: /^收藏到歌单/,
        mode: /^(顺序播放|随机播放|列表循环|单曲循环|心动模式)/,
        mute: /^(静音|解除静音)/,
      };
      const candidates = [];
      for (const scope of this.scopes()) {
        for (const element of scope.querySelectorAll(selectors[action])) {
          const target = element.matches('button, [role="button"], .lyric-operator .icon') ? element
            : element.querySelector('button, [role="button"]') || element;
          if (!candidates.includes(target)) candidates.push(target);
        }
        if (labels[action] && !candidates.length) {
          for (const element of scope.querySelectorAll('button, [role="button"]')) {
            if (labels[action].test(this.label(element)) && !candidates.includes(element)) candidates.push(element);
          }
        }
      }
      return candidates.find((element) => this.visible(element) && this.enabled(element))
        || candidates.find((element) => this.enabled(element)) || candidates[0] || null;
    }

    click(action) {
      const element = this.control(action);
      if (!this.enabled(element)) return false;
      element.click();
      return true;
    }

    collectionDialog() {
      return Array.from(document.querySelectorAll('.cmd-modal-content')).find((dialog) =>
        text(dialog.querySelector('.cmd-modal-title')) === '收藏到歌单') || null;
    }

    modalOpen(except = null) {
      return Array.from(document.querySelectorAll(BLOCKING_DIALOG)).some((element) => {
        if (element === this.page || element.contains(this.page)) return false;
        if (except && (element === except || element.contains(except))) return false;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden'
          && style.display !== 'none' && Number(style.opacity) > 0;
      });
    }

    hoverVolume(enter) {
      const element = this.control('mute');
      if (!element) return;
      element.dispatchEvent(new MouseEvent(enter ? 'mouseover' : 'mouseout', {
        bubbles: true, relatedTarget: enter ? null : document.body,
      }));
    }

    slider(kind) {
      const label = kind === 'seek' ? '播放进度调节' : '音量调节';
      for (const scope of [...this.scopes(), ...(kind === 'volume' ? [document] : [])]) {
        const candidates = scope.querySelectorAll(`[aria-label="${label}"]`);
        for (const candidate of candidates) {
          const track = candidate.matches('input') ? candidate.parentElement?.closest('div[aria-label]') : candidate;
          const input = track?.querySelector('input[type="range"]');
          if (track && input && (kind === 'volume' || track.getBoundingClientRect().width > 0)) return { track, input };
        }
        if (kind === 'seek') {
          const track = scope.querySelector('.slider-vinyl, .slider-default');
          const input = track?.querySelector('input[type="range"]');
          if (input && track.getBoundingClientRect().width > 0) return { track, input };
        }
      }
      return null;
    }

    setSlider(kind, value) {
      const slider = this.slider(kind);
      if (!slider || slider.input.disabled) return false;
      const { track, input } = slider;
      const min = finite(input.min);
      const max = finite(input.max);
      if (max <= min) return false;
      if (kind === 'volume') {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (!setter) return false;
        setter.call(input, String(clamp(value, min, max)));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      const fraction = clamp((value - min) / (max - min), 0, 1);
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const vertical = input.getAttribute('aria-orientation') === 'vertical';
      const rtl = getComputedStyle(track).direction === 'rtl';
      const event = {
        bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1,
        pointerType: 'mouse', pointerId: 16031, isPrimary: true,
        clientX: rect.left + rect.width * (vertical ? 0.5 : rtl ? 1 - fraction : fraction),
        clientY: rect.top + rect.height * (vertical ? 1 - fraction : 0.5),
      };
      track.dispatchEvent(new PointerEvent('pointerdown', event));
      window.dispatchEvent(new PointerEvent('pointerup', { ...event, buttons: 0 }));
      return true;
    }

    mode() {
      const actual = this.state().playing?.playingMode;
      if (modes[actual]) return actual;
      const label = this.label(this.control('mode'));
      const fromDOM = Object.keys(modes).find((key) => label.includes(modes[key].label));
      return fromDOM || actual || '';
    }

    lyricMode() {
      if (this.control('roman')?.classList.contains('enabled')) return 'roman';
      if (this.control('translate')?.classList.contains('enabled')) return 'translate';
      const mode = this.state().setting?.lyricMode;
      return ['roman', 'translate'].includes(mode) ? mode : 'original';
    }

    artwork(state) {
      const playing = state.playing || {};
      const tracks = [playing.curTrack, playing.curPlaying?.track];
      const avatarNodes = this.page?.querySelectorAll('.together-head img, [class*="avatar"] img, img[class*="avatar"]') || [];
      const identity = (value) => {
        const url = imageURL(value);
        return url ? new URL(url).pathname : '';
      };
      const avatars = new Set([
        state.host?.avatarUrl,
        ...Array.from(avatarNodes, (node) => node.currentSrc || node.src),
      ].map(identity).filter(Boolean));
      const selectors = '.cover-container [class*="Cover_"] img, .cover-container-new [class*="Cover_"] img';
      const coverNodes = [
        ...Array.from(this.page?.querySelectorAll(selectors) || []),
        ...document.querySelectorAll('.miniVinylWrapper img'),
      ];
      const candidates = [
        playing.resourceCoverUrl,
        ...tracks.flatMap((track) => [track?.album?.picUrl, track?.al?.picUrl, track?.album?.coverImgUrl]),
        ...coverNodes.filter((node) => !node.closest('.together-head, [class*="avatar"], [class*="Avatar"]'))
          .map((node) => node.currentSrc || node.src),
      ];
      for (const candidate of candidates) {
        const url = imageURL(candidate);
        if (!url || avatars.has(identity(url))) continue;
        if (/\/(?:style\/web2\/img|static|assets)\//i.test(new URL(url).pathname)) continue;
        return url;
      }
      return '';
    }

    wordLyrics(state) {
      const lyric = state['async:lyric'];
      const info = lyric?.yrcInfo;
      const raw = typeof info?.yrc === 'string' ? info.yrc : '';
      const id = String(state.playing?.resourceTrackId || state.playing?.curTrack?.id || '');
      if (this.wordCache?.id !== id || this.wordCache.raw !== raw) {
        const blocked = Boolean(this.wordCache && this.wordCache.id !== id && this.wordCache.raw === raw && raw);
        this.wordCache = { id, raw, blocked, lines: blocked ? [] : parseYrc(raw) };
      }
      if (lyric?.isLoading || this.wordCache.blocked || !this.wordCache.lines.some((line) => line.words.length)) return [];
      const mode = this.lyricMode();
      const captionRaw = (mode === 'roman' ? info.yrcRoma : mode === 'translate' ? info.yrcTrans : '') || '';
      if (this.captionCache?.raw !== captionRaw) {
        this.captionCache = { raw: captionRaw, lines: parseTimedText(captionRaw) };
      }
      const offset = finite(lyric.offset);
      const fallback = mode === 'roman' ? lyric.romaLyricLines : mode === 'translate' ? lyric.tlyricLines : [];
      return this.wordCache.lines.map((line) => ({
        time: line.time - offset, end: line.end - offset, main: line.main,
        words: line.words.map((word) => ({ ...word, start: word.start - offset, end: word.end - offset })),
        sub: matchingSubtitle(this.captionCache.lines, line.time)
          || matchingSubtitle(fallback, line.time - offset),
        current: false,
      }));
    }

    snapshot() {
      const state = this.state();
      const playing = state.playing || {};
      const title = this.page?.querySelector('[class*="TrackTitleContainer_"]');
      const seek = this.slider('seek');
      this.timeInput = seek?.input || null;
      const volume = this.slider('volume');
      const artist = playing.resourceArtists?.map((item) => item.name).filter(Boolean).join('、')
        || text(title?.querySelector('.info-line .info:nth-child(2)')).replace(/^歌手[：:]?\s*/, '');
      const likeButton = this.control('like');
      const nativeLines = this.page?.querySelectorAll('#mod_pc_lyric_record li[data-time]');
      let lines = [];
      if (nativeLines?.length) {
        lines = Array.from(nativeLines, (line) => {
          const paragraphs = line.querySelectorAll('p');
          return {
            time: finite(line.dataset.time),
            main: paragraphs.length ? text(paragraphs[0]) : text(line),
            sub: paragraphs.length > 1 ? text(paragraphs[1]) : '',
            current: line.classList.contains('current'),
          };
        });
      } else {
        const lyric = state['async:lyric'];
        const subtitles = this.lyricMode() === 'roman' ? lyric?.romaLyricLines
          : this.lyricMode() === 'translate' ? lyric?.tlyricLines : [];
        lines = (lyric?.lyricLines || []).map((line, index) => ({
          time: finite(line.time), main: String(line.lyric || ''),
          sub: String(subtitles?.[index]?.lyric || ''), current: false,
        }));
      }
      const wordLines = this.wordLyrics(state);
      if (wordLines.length) lines = wordLines;
      const playButton = this.control('play');
      const nativePlaying = playButton?.classList.contains('play-pause-btn')
        || Boolean(playButton?.querySelector('[title^="暂停"]'));
      const duration = finite(seek?.input.max, finite(playing.resourceDuration));
      const current = finite(seek?.input.value, finite(playing.restoreResource?.current));
      const lyricEmpty = text(this.page?.querySelector('[class*="NoLyric"]'));
      return {
        id: String(playing.resourceTrackId || playing.curTrack?.id || ''),
        title: playing.resourceName || text(title?.querySelector('.title')) || '',
        artist,
        album: playing.curTrack?.album?.name || '',
        cover: this.artwork(state),
        playing: typeof playing.playingState === 'number' ? playing.playingState === 2 : nativePlaying,
        duration, current, lines,
        wordTimed: wordLines.length > 0,
        lyricLoading: Boolean(state['async:lyric']?.isLoading),
        lyricSource: state['async:lyric']?.lyricLines,
        volume: finite(playing.playingVolume, volume ? finite(volume.input.value) : NaN),
        canSeek: Boolean(seek && !seek.input.disabled && duration > 0),
        canVolume: Boolean((volume && !volume.input.disabled) || this.control('mute')),
        liked: Boolean(playing.resourceTrackId && state['async:hostResource']?.likeTracksMap?.[playing.resourceTrackId])
          || this.label(likeButton).includes('取消喜欢'),
        mode: this.mode(),
        trial: Boolean(playing.freeTrialInfo),
        lyricEmpty: lyricEmpty || '暂无滚动歌词',
        lyricEmptyReady: Boolean(lyricEmpty),
        nativeIndex: lines.findIndex((line) => line.current),
      };
    }
  }

  const icons = {
    down: '<path d="m5 9 7 7 7-7"/>',
    play: '<path d="m9 5 11 7-11 7Z" fill="currentColor" stroke="none"/>',
    pause: '<rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/>',
    prev: '<path d="M5 5v14m14-14L7 12l12 7Z" fill="currentColor"/>',
    next: '<path d="M19 5v14M5 5l12 7-12 7Z" fill="currentColor"/>',
    heart: '<path d="M20.3 5.7a5.2 5.2 0 0 0-7.3 0L12 6.8l-1.1-1.1a5.2 5.2 0 0 0-7.3 7.4L12 21l8.3-7.9a5.2 5.2 0 0 0 0-7.4Z"/>',
    shuffle: '<path d="M3 6h2c5 0 9 12 14 12h2m-4-4 4 4-4 4M3 18h2c2 0 4-2 6-6s5-6 8-6h2m-4-4 4 4-4 4"/>',
    repeat: '<path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/>',
    repeatOne: '<path d="m17 2 4 4-4 4M3 10V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14 0v1a3 3 0 0 1-3 3H3M10 10l2-1v6m-2 0h4"/>',
    order: '<path d="M3 6h18M3 12h12M3 18h12m4-3 3 3-3 3"/>',
    collect: '<path d="M3 7h7l2-3h9v16H3ZM12 10v7m-3-3.5h6"/>',
    volume: '<path d="m11 4-6 5H2v6h3l6 5Zm4 4a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
    mute: '<path d="m11 4-6 5H2v6h3l6 5Zm5 5 6 6m0-6-6 6"/>',
    lyrics: '<path d="M4 5h16M4 12h12M4 19h8m8-7v9m-3-3 3 3 3-3"/>',
    full: '<path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"/>',
    settings: '<path d="M4 7h16M4 17h16M8 4v6m8 4v6"/>',
    restore: '<path d="M4 10a8 8 0 1 1 0 5m0-11v6h6"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    note: '<path d="M9 18V5l12-2v13M9 8l12-2"/><ellipse cx="5.5" cy="18.5" rx="3.5" ry="2.5"/><ellipse cx="17.5" cy="16.5" rx="3.5" ry="2.5"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.note}</svg>`;
  const button = (action, name, label, className = '') => `<button type="button" class="icon-button ${className}" data-action="${action}" title="${label}" aria-label="${label}">${icon(name)}</button>`;

  const host = document.createElement('div');
  host.id = ID;
  host.style.cssText = 'position:fixed;inset:0;z-index:1100;pointer-events:none;overflow:hidden;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { color-scheme: dark; font: 15px/1.5 "Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; color: #fff; }
      *, *::before, *::after { box-sizing: border-box; }
      [hidden] { display: none !important; }
      button, input { font: inherit; }
      button { -webkit-tap-highlight-color: transparent; color: inherit; border: 0; background: none; cursor: pointer; }
      button:disabled, input:disabled { opacity: .3; cursor: not-allowed; }
      button:focus-visible, input:focus-visible, .lyric-viewport:focus-visible { outline: 2px solid #fff; outline-offset: 5px; }
      svg { width: 24px; height: 24px; display: block; flex: none; }
      .entry { position: fixed; right: 22px; bottom: 106px; pointer-events: auto; padding: 8px 15px; border: 1px solid #ffffff24; border-radius: 24px; background: #22232ce8; box-shadow: 0 4px 20px #0002; color: #fff; font-size: 12px; letter-spacing: .04em; backdrop-filter: blur(16px); }
      .entry:hover { background: #3b3d4a; }
      .player { --font: 34px; --shade: .38; --left-width: min(43vh, 32vw, 480px); position: absolute; inset: 0; overflow: hidden; pointer-events: auto; background: #15151a; isolation: isolate; }
      .player.entering { animation: player-slide-in 380ms cubic-bezier(.16,1,.3,1) backwards; }
      .background { position: absolute; inset: 0; z-index: -3; overflow: hidden; background: #292735; pointer-events: none; }
      .art-scene { position: absolute; inset: -12%; opacity: 0; transition: opacity 1.5s ease; contain: paint; }
      .art-scene::before { content: ''; position: absolute; inset: -6%; background: var(--art) center/cover; filter: blur(70px) saturate(1.35); opacity: .65; }
      .art-scene.visible { opacity: 1; }
      .art-cloud { position: absolute; width: 88%; height: 100%; left: -12%; top: -20%; background: var(--art) 20% 25%/160% 160%; filter: blur(clamp(36px, 5vw, 72px)) saturate(1.7) brightness(1.12); mask-image: radial-gradient(ellipse at center, #000 18%, #000b 44%, transparent 72%); transform: translate(-8%, 8%) rotate(-20deg); animation: drift-a 18s linear -5s infinite; will-change: transform; }
      .art-cloud:nth-child(2) { width: 94%; height: 108%; left: 36%; top: -4%; background-position: 85% 30%; transform: translate(8%, -10%) rotate(110deg); animation: drift-b 22s linear -11s infinite; opacity: .9; }
      .art-cloud:nth-child(3) { width: 90%; height: 100%; left: 10%; top: 40%; background-position: 45% 90%; transform: translate(-12%, 4%) rotate(220deg); animation: drift-c 26s linear -17s infinite; opacity: .85; }
      .shade { position: absolute; inset: 0; background: linear-gradient(110deg, #0002, #09091238), rgb(0 0 0 / var(--shade)); z-index: -2; }
      .shade::after { content: ""; position: absolute; inset: 0; background: radial-gradient(ellipse at 45% 45%, transparent 25%, #0505094a); }
      .topbar { position: absolute; left: 0; right: 0; top: 0; height: 68px; display: flex; justify-content: space-between; align-items: center; padding: 12px 30px; z-index: 5; }
      .top-actions, .bottom-actions { display: flex; gap: 12px; align-items: center; }
      .icon-button { width: 42px; height: 42px; display: inline-flex; align-items: center; justify-content: center; border-radius: 10px; color: #ffffffb8; transition: background 180ms, color 180ms, transform 180ms; flex: none; }
      .icon-button:hover:not(:disabled) { background: #ffffff12; color: #fff; }
      .icon-button:active:not(:disabled) { transform: scale(.9); }
      .icon-button[aria-pressed="true"] { color: #fff; background: #ffffff14; }
      .left-column { position: absolute; left: 25%; top: 51%; transform: translate(-50%, -50%); width: var(--left-width); display: flex; flex-direction: column; gap: clamp(15px, 2.5vh, 30px); transition: left 500ms cubic-bezier(.5,0,.5,1); }
      .cover { width: 100%; aspect-ratio: 1; position: relative; display: grid; place-items: center; }
      .cover-plate { width: 100%; height: 100%; position: relative; border-radius: 12px; overflow: hidden; background: #ffffff0a; box-shadow: 0 24px 56px #0006, 0 4px 14px #0003; transition: transform 650ms cubic-bezier(.22,1,.36,1); }
      .cover-plate::after { content: ""; position: absolute; inset: 0; border: 1px solid #ffffff1a; border-radius: inherit; pointer-events: none; }
      .cover-plate img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0; transition: opacity 600ms; }
      .cover-plate img.visible { opacity: 1; }
      .cover-placeholder { height: 100%; display: grid; place-items: center; color: #ffffff35; background: linear-gradient(145deg, #fff1, #0002); }
      .cover-placeholder svg { width: 20%; height: 20%; stroke-width: 1; }
      .player.paused .cover-plate { transform: scale(.82); }
      .controls { display: flex; flex-direction: column; gap: clamp(10px, 1.8vh, 22px); }
      .music-info { display: flex; gap: 12px; align-items: center; }
      .music-text { flex: 1; min-width: 0; }
      h1 { font-size: clamp(18px, 2.6vh, 28px); line-height: 1.35; font-weight: 650; margin: 0 0 3px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; letter-spacing: -.025em; }
      .artist { color: #ffffffa8; font-size: clamp(13px, 1.9vh, 19px); margin: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .like { margin-right: -10px; }
      .like[aria-pressed="true"] { background: none; }
      .like[aria-pressed="true"] svg { fill: currentColor; }
      .music-actions { display: flex; gap: 2px; }
      .music-actions .icon-button { width: 36px; }
      .icon-button.pending { opacity: .5; cursor: progress; }
      .progress-block { width: 100%; }
      input[type="range"] { --fill: 0%; appearance: none; -webkit-appearance: none; display: block; width: 100%; height: 24px; margin: 0; border: none; border-radius: 20px; background: transparent; cursor: pointer; touch-action: none; }
      input[type="range"]::-webkit-slider-runnable-track { height: 5px; border-radius: 10px; background: linear-gradient(to right, #ffffffad var(--fill), #ffffff26 var(--fill)); }
      input[type="range"]::-moz-range-track { height: 5px; border-radius: 10px; background: linear-gradient(to right, #ffffffad var(--fill), #ffffff26 var(--fill)); }
      input[type="range"]::-webkit-slider-thumb { appearance: none; width: 11px; height: 11px; border-radius: 50%; background: #fff; margin-top: -3px; opacity: 0; transition: opacity 150ms; box-shadow: 0 1px 4px #0003; }
      input[type="range"]::-moz-range-thumb { width: 11px; height: 11px; border: none; border-radius: 50%; background: #fff; opacity: 0; }
      input[type="range"]:hover::-webkit-slider-thumb, input[type="range"]:focus-visible::-webkit-slider-thumb { opacity: 1; }
      input[type="range"]:hover::-moz-range-thumb, input[type="range"]:focus-visible::-moz-range-thumb { opacity: 1; }
      .progress-labels { display: flex; justify-content: space-between; align-items: center; gap: 8px; color: #ffffff91; font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; }
      .remaining { padding: 0; color: inherit; min-width: 44px; text-align: right; }
      .media-controls { display: flex; justify-content: space-between; align-items: center; margin: -3px -8px; }
      .media-controls .icon-button { width: 17%; height: clamp(40px, 7vh, 66px); }
      .media-controls .transport svg { width: clamp(26px, 4vh, 38px); height: clamp(26px, 4vh, 38px); }
      .media-controls .play svg { width: clamp(38px, 6vh, 54px); height: clamp(38px, 6vh, 54px); }
      .media-controls .mode svg { width: 20px; height: 20px; opacity: .8; }
      .volume-control { display: flex; align-items: center; gap: 14px; color: #ffffff80; }
      .volume-control .icon-button { width: 24px; height: 30px; border-radius: 6px; }
      .volume-control svg { width: 19px; height: 19px; }
      .volume-control input { flex: 1; min-width: 0; }
      .volume-max { opacity: .6; }
      .volume-value { min-width: 40px; font-size: 11px; font-variant-numeric: tabular-nums; text-align: right; color: #ffffff9c; }
      .popup { position: absolute; right: 30px; bottom: 78px; width: min(260px, calc(100vw - 32px)); padding: 10px; border: 1px solid #fff2; border-radius: 16px; background: #25252ef5; backdrop-filter: blur(30px); box-shadow: 0 18px 70px #0005; z-index: 15; }
      .popup h2 { font-size: 12px; margin: 6px 10px 10px; color: #ffffff80; }
      .popup button { display: flex; gap: 12px; width: 100%; align-items: center; min-height: 44px; padding: 9px 12px; text-align: left; border-radius: 9px; font-size: 13px; }
      .popup button:hover:not(:disabled), .popup button[aria-checked="true"] { background: #ffffff12; }
      .popup button[aria-checked="true"]::after { content: '✓'; margin-left: auto; }
      .lyric-viewport { position: absolute; left: 52%; top: 10%; right: 5%; bottom: 9%; overflow: hidden; overscroll-behavior: contain; mask-image: linear-gradient(transparent, #000 12%, #000 86%, transparent); transition: opacity 300ms; touch-action: pan-y; }
      .lyric-list { position: relative; width: 100%; }
      .lyric-track-outgoing { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
      .lyric-line { display: block; width: 100%; text-align: left; padding: clamp(12px, 2.1vh, 26px) 18px; margin: 0; font-size: var(--font); font-weight: 750; letter-spacing: -.035em; line-height: 1.4; overflow-wrap: anywhere; color: #fff; opacity: var(--opacity, .48); filter: blur(var(--blur, 0px)); transform: translateY(0); transition: filter 450ms, opacity 450ms, background 180ms; border-radius: 12px; }
      .lyric-line:hover { background: #ffffff0d; opacity: 1 !important; filter: none !important; }
      .lyric-line:focus-visible { outline-offset: -3px; filter: none !important; opacity: 1 !important; }
      .lyric-line.current { opacity: 1; filter: none; }
      .lyric-main { white-space: pre-wrap; }
      .lyric-word { display: inline-block; max-width: 100%; white-space: pre-wrap; }
      .lyric-line.current .lyric-word { color: transparent; background: linear-gradient(90deg, #fff 0%, #fff var(--word-fill, 0%), #ffffff60 var(--word-fill, 0%), #ffffff60 100%); background-clip: text; -webkit-background-clip: text; }
      .lyric-line.current .lyric-word.singing { filter: drop-shadow(0 0 var(--word-glow, 0em) #ffffff85); }
      .player.still .lyric-word.singing { transform: none; filter: none; }
      .lyric-line .translation { display: block; margin-top: 5px; font-size: .5em; font-weight: 500; line-height: 1.6; letter-spacing: 0; opacity: .72; }
      .player.no-translation .translation { display: none; }
      .player.no-blur .lyric-line { filter: none; }
      .lyric-empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; padding: 18px; gap: 18px; color: #ffffff9c; font-size: clamp(20px, 3vw, 36px); font-weight: 650; }
      .lyric-empty svg { width: 42px; height: 42px; opacity: .4; }
      .follow { position: absolute; bottom: 80px; right: 7%; border-radius: 30px; padding: 9px 20px; background: #2b2b35e6; border: 1px solid #fff2; font-size: 12px; z-index: 3; }
      .bottom-bar { position: absolute; bottom: 15px; left: 30px; right: 30px; display: flex; align-items: center; justify-content: flex-end; }
      .collect-layer { position: absolute; inset: 0; z-index: 30; display: grid; place-items: center; padding: 20px; background: #09091070; backdrop-filter: blur(18px); }
      .collect-dialog { width: min(440px, 100%); max-height: min(600px, 85dvh); display: flex; flex-direction: column; border: 1px solid #ffffff24; border-radius: 24px; background: #25252eeF; box-shadow: 0 30px 100px #0006; overflow: hidden; }
      .collect-header { display: flex; align-items: center; justify-content: space-between; padding: 18px 20px 8px 26px; }
      .collect-header h2 { margin: 0; font-size: 20px; font-weight: 650; }
      .collect-song { padding: 0 26px 18px; margin: 0; color: #ffffff80; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 13px; }
      .collect-list { min-height: 0; padding: 0 12px 16px; overflow: auto; overscroll-behavior: contain; }
      .collect-item { width: 100%; min-height: 72px; display: flex; gap: 16px; align-items: center; padding: 10px 14px; text-align: left; border-radius: 14px; }
      .collect-item:hover:not(:disabled), .collect-item:focus-visible { background: #ffffff0e; }
      .collect-item img, .collect-item .collect-art { width: 48px; height: 48px; flex: none; border-radius: 10px; object-fit: cover; background: #ffffff0c; }
      .collect-item .collect-art { display: grid; place-items: center; }
      .collect-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .collect-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 15px; }
      .collect-count { font-size: 12px; color: #ffffff70; }
      .collect-status { margin: 0; padding: 0 26px 18px; font-size: 13px; color: #ffffff8c; }
      .collect-header, .collect-song, .collect-status, .collect-native { flex-shrink: 0; }
      .collect-native { margin: 0 26px 20px; padding: 8px; border-radius: 8px; font-size: 12px; color: #ffffff80; text-decoration: underline; text-underline-offset: 4px; }
      .player.cover-only .left-column { left: 50%; }
      .player.cover-only .lyric-viewport { opacity: 0; pointer-events: none; visibility: hidden; }
      .settings { position: absolute; top: 68px; right: 30px; width: 310px; max-width: calc(100% - 32px); max-height: calc(100% - 148px); overflow: auto; padding: 22px; z-index: 10; border-radius: 18px; border: 1px solid #ffffff20; background: #202027f5; box-shadow: 0 16px 64px #0005; backdrop-filter: blur(24px); }
      .settings-header { display: flex; align-items: center; justify-content: space-between; margin: -5px -8px 12px 0; }
      .settings h2 { font-size: 16px; margin: 0; font-weight: 650; }
      .setting-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0; font-size: 13px; }
      .setting-range { display: block; padding: 10px 0; font-size: 13px; }
      .setting-range span { display: flex; justify-content: space-between; margin-bottom: 6px; }
      .setting-range output { color: #ffffff90; font-size: 12px; }
      .settings input[type="checkbox"] { appearance: none; width: 34px; height: 20px; border: 1px solid #fff4; border-radius: 20px; background: #fff1; flex: none; cursor: pointer; margin: 0; position: relative; }
      .settings input[type="checkbox"]::after { content: ""; position: absolute; width: 12px; height: 12px; top: 3px; left: 3px; background: #ffffff91; border-radius: 50%; transition: transform 180ms; }
      .settings input:checked { background: #ffffffb3; border-color: transparent; }
      .settings input:checked::after { transform: translateX(14px); background: #25252d; }
      .settings-help { font-size: 11px; line-height: 1.8; color: #ffffff80; margin-top: 14px; border-top: 1px solid #fff1; padding-top: 14px; }
      .motion-status { margin: -4px 0 8px; color: #ffffff80; font-size: 11px; line-height: 1.7; }
      .reset { font-size: 12px; padding: 8px 0 0; color: #ffffffa0; text-decoration: underline; text-underline-offset: 4px; }
      .toast { position: fixed; bottom: 86px; left: 50%; transform: translateX(-50%); max-width: min(520px, 85vw); padding: 10px 18px; border-radius: 12px; background: #202028f5; border: 1px solid #fff2; color: #fff; font-size: 12px; text-align: center; box-shadow: 0 8px 40px #0003; pointer-events: none; z-index: 20; }
      .player.still .art-cloud, .player.paused .art-cloud, .player.suspended .art-cloud, .art-scene:not(.visible) .art-cloud { animation-play-state: paused; will-change: auto; }
      .player.still .lyric-line, .player.still .cover-plate, .player.still .left-column { transition-duration: 120ms; transition-delay: 0ms; }
      @keyframes player-slide-in { from { transform: translate3d(0, 100%, 0); } to { transform: none; } }
      @keyframes drift-a {
        0% { transform: translate(-8%, 8%) rotate(-20deg); }
        25% { transform: translate(30%, 0%) rotate(70deg); }
        50% { transform: translate(26%, 34%) rotate(160deg); }
        75% { transform: translate(-10%, 28%) rotate(250deg); }
        100% { transform: translate(-8%, 8%) rotate(340deg); }
      }
      @keyframes drift-b {
        0% { transform: translate(8%, -10%) rotate(110deg); }
        25% { transform: translate(-28%, 4%) rotate(20deg); }
        50% { transform: translate(-20%, 30%) rotate(-70deg); }
        75% { transform: translate(10%, 20%) rotate(-160deg); }
        100% { transform: translate(8%, -10%) rotate(-250deg); }
      }
      @keyframes drift-c {
        0% { transform: translate(-12%, 4%) rotate(220deg); }
        25% { transform: translate(20%, -24%) rotate(310deg); }
        50% { transform: translate(28%, -4%) rotate(400deg); }
        75% { transform: translate(-8%, 16%) rotate(490deg); }
        100% { transform: translate(-12%, 4%) rotate(580deg); }
      }
      @media (min-height: 1000px) { .player { --left-width: min(47vh, 34vw, 560px); } }
      @media (max-height: 650px) and (min-width: 761px) { .player { --left-width: min(38vh, 29vw); } .left-column { gap: 10px; } .controls { gap: 6px; } .topbar { height: 50px; } .media-controls .icon-button { height: 38px; } .volume-control { height: 22px; } .bottom-bar { bottom: 5px; } }
      @media (max-width: 760px) { .player { --left-width: min(30vh, 58vw); overflow-y: auto; } .topbar { padding: 8px 14px; height: 56px; } .top-actions { gap: 2px; } .left-column { top: 76px; left: 50%; transform: translateX(-50%); width: min(84vw, 390px); gap: 18px; } .cover { width: min(30vh, 58vw); align-self: center; } .controls { gap: 8px; } .music-info h1 { font-size: 18px; } .artist { font-size: 13px; } .media-controls .icon-button { height: 40px; } .media-controls .play svg { width: 38px; height: 38px; } .volume-control { display: none; } .lyric-viewport { top: calc(30vh + 284px); left: 7%; right: 7%; bottom: 66px; min-height: 100px; } .lyric-line { font-size: calc(var(--font) * .76); padding: 14px 10px; } .bottom-bar { left: 16px; right: 16px; bottom: 10px; } .bottom-actions { gap: 6px; } .settings { top: 58px; right: 16px; } .player.cover-only .left-column { top: 50%; transform: translate(-50%, -50%); } .player.cover-only .cover { width: min(42vh, 76vw); } }
      @media (max-width: 760px) and (max-height: 700px) { .left-column { top: 60px; gap: 10px; } .cover { width: min(23vh, 45vw); } .lyric-viewport { top: calc(23vh + 245px); } .controls { gap: 4px; } .lyric-line { padding: 10px; } }
      @media (max-width: 760px) { .volume-control { display: flex; height: 24px; } .lyric-viewport { top: calc(30vh + 314px); } .popup { right: 16px; } }
      @media (max-width: 760px) and (max-height: 700px) { .lyric-viewport { top: calc(23vh + 275px); } }
      @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition-duration: 0.01ms !important; transition-delay: 0ms !important; } }
      @media (forced-colors: active) { .player { background: Canvas; color: CanvasText; } .background, .shade { display: none; } button { color: ButtonText; } .lyric-line { filter: none !important; } .current { outline: 2px solid Highlight; } input[type="range"] { appearance: auto; } }
      @media (forced-colors: active) { .lyric-line.current .lyric-word { color: CanvasText; background: none; } .lyric-line.current .lyric-word.singing { text-decoration: underline; transform: none; filter: none; } }
    </style>
    <button type="button" class="entry" data-action="enable" title="打开原生播放页后自动启用 batter-webplayer 视图">batter-webplayer 视图</button>
    <section class="player" role="dialog" aria-label="batter-webplayer 沉浸播放页" hidden>
      <div class="background" aria-hidden="true">
        <div class="art-scene"><div class="art-cloud"></div><div class="art-cloud"></div><div class="art-cloud"></div></div>
        <div class="art-scene"><div class="art-cloud"></div><div class="art-cloud"></div><div class="art-cloud"></div></div>
      </div>
      <div class="shade" aria-hidden="true"></div>
      <header class="topbar">
        ${button('close', 'down', '收起播放页 · Esc')}
        <div class="top-actions">
          ${button('restore', 'restore', '还原网易云界面')}
          ${button('settings', 'settings', '视觉设置')}
        </div>
      </header>
      <div class="left-column">
        <div class="cover"><div class="cover-plate"><div class="cover-placeholder">${icon('note')}</div><img alt="" referrerpolicy="no-referrer"><img alt="" referrerpolicy="no-referrer"></div></div>
        <div class="controls">
          <div class="music-info"><div class="music-text"><h1>等待播放</h1><p class="artist">网易云音乐</p></div><div class="music-actions">${button('collect', 'collect', '收藏到歌单')}${button('like', 'heart', '喜欢这首歌', 'like')}</div></div>
          <div class="progress-block">
            <input type="range" class="seek" aria-label="播放进度" min="0" max="100" step="0.1" value="0">
            <div class="progress-labels"><span class="elapsed">0:00</span><button type="button" class="remaining" data-action="remaining" title="切换总时长 / 剩余时长">−0:00</button></div>
          </div>
          <div class="media-controls">
            ${button('shuffle', 'shuffle', '随机播放', 'mode')}
            ${button('prev', 'prev', '上一首', 'transport')}
            ${button('play', 'play', '播放 / 暂停 · 空格', 'play')}
            ${button('next', 'next', '下一首', 'transport')}
            ${button('repeat', 'repeat', '选择顺序 / 列表循环 / 单曲循环', 'mode')}
          </div>
          <div class="volume-control">${button('mute', 'volume', '静音 / 恢复音量')}<input type="range" class="volume" aria-label="音量" min="0" max="1" step="0.01" value="0.5"><output class="volume-value">50%</output></div>
        </div>
      </div>
      <div class="lyric-viewport" tabindex="0" role="region" aria-label="歌词，可滚动浏览，点击歌词跳转播放"><div class="lyric-list"></div><div class="lyric-empty" hidden>${icon('note')}<span>等待歌词</span></div></div>
      <button type="button" class="follow" data-action="follow" hidden>回到正在播放</button>
      <footer class="bottom-bar"><div class="bottom-actions">${button('lyrics', 'lyrics', '显示 / 隐藏歌词')}${button('fullscreen', 'full', '浏览器全屏 · F')}</div></footer>
      <div class="collect-layer" hidden><section class="collect-dialog" role="dialog" aria-modal="true" aria-labelledby="collect-title"><header class="collect-header"><h2 id="collect-title">添加到歌单</h2>${button('collect-close', 'close', '关闭歌单选择')}</header><p class="collect-song"></p><p class="collect-status" role="status" aria-live="polite">正在加载歌单…</p><div class="collect-list"></div><button type="button" class="collect-native" data-action="collect-native">使用网易云原生面板</button></section></div>
      <div class="popup mode-menu" role="menu" aria-label="播放模式" hidden><h2>播放模式</h2>${['playOrder', 'playCycle', 'playOneCycle', 'playRandom'].map((mode) => `<button type="button" role="menuitemradio" aria-checked="false" data-mode="${mode}">${icon(modes[mode].icon)}${modes[mode].label}</button>`).join('')}</div>
      <aside class="settings" aria-label="视觉设置" hidden>
        <div class="settings-header"><h2>让音乐占满视野</h2>${button('settings', 'close', '关闭设置')}</div>
        <label class="setting-row">动态效果与流动背景<input type="checkbox" data-setting="motion" aria-describedby="motion-status"></label>
        <p class="motion-status" id="motion-status" role="status" aria-live="polite"></p>
        <p class="motion-status lyric-status" role="status" aria-live="polite">正在读取原站歌词时间轴…</p>
        <label class="setting-row">歌词景深模糊<input type="checkbox" data-setting="blur"></label>
        <label class="setting-row">显示翻译 / 音译<input type="checkbox" data-setting="translation"></label>
        <label class="setting-range"><span>歌词字号<output class="font-value"></output></span><input type="range" min="24" max="52" step="1" data-setting="font" aria-label="歌词字号"></label>
        <label class="setting-range"><span>背景暗度<output class="shade-value"></output></span><input type="range" min="20" max="70" step="1" data-setting="shade" aria-label="背景暗度"></label>
        <button type="button" class="reset" data-action="reset">恢复默认视觉设置</button>
        <div class="settings-help">空格：播放 / 暂停 · ← →：快退 / 快进<br>F：浏览器全屏 · Esc：关闭面板或收起<br>滚动浏览歌词，停留 4 秒后自动跟随<br>音量支持拖动和滚轮<br>播放、收藏与试听限制由网易云管理</div>
      </aside>
    </section>
    <div class="toast" role="status" aria-live="polite" hidden></div>
  `;
  document.body.append(host);

  const $ = (selector) => shadow.querySelector(selector);
  const $$ = (selector) => Array.from(shadow.querySelectorAll(selector));
  const ui = {
    player: $('.player'), entry: $('.entry'), title: $('h1'), artist: $('.artist'),
    cover: $$('.cover-plate img'), scenes: $$('.art-scene'), seek: $('.seek'),
    volume: $('.volume'), elapsed: $('.elapsed'), remaining: $('.remaining'),
    viewport: $('.lyric-viewport'), list: $('.lyric-list'), empty: $('.lyric-empty'),
    follow: $('.follow'), settings: $('.settings'), toast: $('.toast'),
    play: $('[data-action="play"]'), like: $('[data-action="like"]'), mute: $('[data-action="mute"]'),
    shuffle: $('[data-action="shuffle"]'), repeat: $('[data-action="repeat"]'),
    modeMenu: $('.mode-menu'), volumeValue: $('.volume-value'),
    collectLayer: $('.collect-layer'), collectDialog: $('.collect-dialog'), collectList: $('.collect-list'),
    collectStatus: $('.collect-status'), collectSong: $('.collect-song'),
    motionStatus: $('.motion-status'),
    lyricStatus: $('.lyric-status'),
  };
  const native = new NativePlayer();
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let active = false;
  let currentSong = '';
  let currentArt = '';
  let artSlot = 0;
  let artGeneration = 0;
  let lyricSignature = '';
  let lyricNodes = [];
  let lyricSprings = [];
  let lyricFrame = 0;
  let lyricFrameAt = 0;
  let lyricSampler = 0;
  let lyricNeedsSnap = true;
  let lyricTransition = null;
  let lyricEntryAnimation = null;
  let lyricExitAnimation = null;
  let outgoingLyrics = null;
  let lyricEmptySong = '';
  let lyricEmptySince = 0;
  let wordNodes = [];
  let wordFrame = 0;
  let paintedWordLine = -1;
  let wordClock = null;
  let wordMedia = null;
  let wordSeekPending = false;
  let lines = [];
  let currentIndex = -2;
  let browsedIndex = null;
  let browseTimer = 0;
  let toastTimer = 0;
  let volumeTimer = 0;
  let seekDragging = false;
  let volumeDragging = false;
  let showRemaining = true;
  let lastVolume = .5;
  let snapshot = null;
  let activePage = null;
  let originalAria = null;
  let originalFocus = null;
  let ownedFullscreen = false;
  let disposed = false;
  let modeBusy = false;
  let modeGeneration = 0;
  let previousMode = 'playCycle';
  let likeBusy = false;
  let volumeTarget = null;
  let volumeCommitAt = 0;
  let volumePreparing = false;
  let volumeGeneration = 0;
  let activationFrame = 0;
  let contentFrame = 0;
  let hydrationRequested = false;
  let observedPage = null;
  let pageDisplay = '';
  let discoveringPage = false;
  let observedStore = null;
  let unsubscribeStore = null;
  let nativeSignature = '';
  let exitAnimation = null;
  let exitTimer = 0;
  let exiting = false;
  let exitRestoreFocus = true;
  let collectionNative = null;
  let collectionWrapper = null;
  let collectionAttribute = null;
  let collectionAria = null;
  let collectionGeneration = 0;
  let collectionSong = '';
  let collectionBusy = false;
  let collectionRows = [];
  let collectionSignature = '';
  let collectionFrame = 0;
  const collectionStyle = document.createElement('style');
  collectionStyle.textContent = '[data-batter-webplayer-collection] { visibility:hidden !important; pointer-events:none !important; }';
  document.head.append(collectionStyle);
  const waits = new Map();
  const wait = (milliseconds) => new Promise((resolve) => {
    const timer = setTimeout(() => { waits.delete(timer); resolve(); }, milliseconds);
    waits.set(timer, resolve);
  });

  const setText = (element, value) => {
    if (element.textContent !== value) element.textContent = value;
  };
  const setIcon = (element, name) => {
    if (element.dataset.icon === name) return;
    element.dataset.icon = name;
    element.innerHTML = icon(name);
  };
  const fillRange = (element) => {
    const min = finite(element.min);
    const max = finite(element.max, 1);
    element.style.setProperty('--fill', `${clamp((finite(element.value) - min) / (max - min || 1) * 100, 0, 100)}%`);
  };
  const toast = (message) => {
    setText(ui.toast, message);
    ui.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, 3600);
  };
  const closeMenus = () => {
    ui.modeMenu.hidden = true;
    ui.repeat.setAttribute('aria-expanded', 'false');
  };
  const releaseCollection = (cancelNative = true, focus = true) => {
    ++collectionGeneration;
    const dialog = collectionNative;
    collectionObserver.disconnect();
    cancelAnimationFrame(collectionFrame);
    collectionFrame = 0;
    if (collectionWrapper) {
      if (collectionAttribute === null) collectionWrapper.removeAttribute('data-batter-webplayer-collection');
      else collectionWrapper.setAttribute('data-batter-webplayer-collection', collectionAttribute);
    }
    if (dialog) {
      if (collectionAria === null) dialog.removeAttribute('aria-hidden');
      else dialog.setAttribute('aria-hidden', collectionAria);
    }
    collectionWrapper = null;
    collectionNative = null;
    collectionRows = [];
    collectionSignature = '';
    collectionBusy = false;
    ui.collectLayer.hidden = true;
    ui.collectList.replaceChildren();
    for (const element of [$('.left-column'), ui.viewport, $('.topbar'), $('.bottom-bar')]) element.inert = false;
    ui.viewport.inert = settings.hideLyrics;
    $('[data-action="collect"]').setAttribute('aria-expanded', 'false');
    if (cancelNative && dialog?.isConnected) dialog.querySelector('.cmd-modal-close')?.click();
    if (focus && active) $('[data-action="collect"]').focus({ preventScroll: true });
  };
  const syncCollection = () => {
    if (!collectionNative || ui.collectLayer.hidden) return;
    if (!collectionNative.isConnected || !collectionNative.getClientRects().length) {
      releaseCollection(false);
      return;
    }
    const rows = Array.from(collectionNative.querySelectorAll('[class*="ListItem_"]'))
      .filter((row) => row.querySelector('.playlist-name, .add-icon'));
    const data = rows.map((row) => ({
      name: text(row.querySelector('.playlist-name')) || '创建新歌单',
      count: text(row.querySelector('.playlist-description')),
      image: imageURL(row.querySelector('.playlist-cover img')?.src),
      create: Boolean(row.querySelector('.add-icon')),
    }));
    collectionRows = rows;
    const signature = JSON.stringify(data);
    if (signature === collectionSignature) return;
    collectionSignature = signature;
    const fragment = document.createDocumentFragment();
    data.forEach((item, index) => {
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'collect-item';
      control.dataset.collectionRow = String(index);
      control.disabled = collectionBusy;
      const art = document.createElement(item.image ? 'img' : 'span');
      if (item.image) { art.src = item.image; art.alt = ''; art.referrerPolicy = 'no-referrer'; }
      else { art.className = 'collect-art'; art.innerHTML = icon(item.create ? 'collect' : 'note'); art.setAttribute('aria-hidden', 'true'); }
      const copy = document.createElement('span');
      copy.className = 'collect-copy';
      const name = document.createElement('span');
      name.className = 'collect-name';
      name.textContent = item.name;
      copy.append(name);
      if (item.count) {
        const count = document.createElement('span');
        count.className = 'collect-count';
        count.textContent = item.count;
        copy.append(count);
      }
      control.append(art, copy);
      fragment.append(control);
    });
    const focused = shadow.activeElement?.dataset.collectionRow;
    ui.collectList.replaceChildren(fragment);
    if (focused !== undefined) ui.collectList.querySelector(`[data-collection-row="${focused}"]`)?.focus({ preventScroll: true });
    setText(ui.collectStatus, data.some((item) => !item.create) ? '选择要添加到的歌单'
      : data.length ? '暂无可用歌单，可以先创建一个' : '正在加载歌单…');
  };
  const collectionObserver = new MutationObserver(() => {
    if (collectionFrame || disposed) return;
    collectionFrame = requestAnimationFrame(() => { collectionFrame = 0; syncCollection(); scheduleActivation(); });
  });
  const attachCollection = (dialog) => {
    if (collectionNative === dialog) return;
    collectionNative = dialog;
    const wrap = dialog.closest('.cmd-modal-wrap') || dialog;
    const parent = wrap.parentElement;
    collectionWrapper = parent && !parent.contains(host) && parent.id !== 'root'
      && parent.querySelectorAll('.cmd-modal-content').length === 1 ? parent : wrap;
    collectionAttribute = collectionWrapper.getAttribute('data-batter-webplayer-collection');
    collectionAria = dialog.getAttribute('aria-hidden');
    collectionWrapper.setAttribute('data-batter-webplayer-collection', '');
    dialog.setAttribute('aria-hidden', 'true');
    collectionObserver.observe(document.body, { childList: true, subtree: true });
    collectionObserver.observe(dialog, { attributes: true, subtree: true, attributeFilter: ['class', 'src'] });
    syncCollection();
    $('[data-action="collect-close"]').focus({ preventScroll: true });
  };
  const openCollection = async () => {
    if (!active || !ui.collectLayer.hidden) return;
    closeMenus();
    ui.settings.hidden = true;
    collectionSong = currentSong;
    const generation = ++collectionGeneration;
    ui.collectLayer.hidden = false;
    collectionBusy = false;
    setText(ui.collectSong, snapshot?.title || ui.title.textContent);
    setText(ui.collectStatus, '正在加载歌单…');
    $('[data-action="collect"]').setAttribute('aria-expanded', 'true');
    for (const element of [$('.left-column'), ui.viewport, $('.topbar'), $('.bottom-bar')]) element.inert = true;
    $('[data-action="collect-close"]').focus({ preventScroll: true });
    if (!native.click('collect')) {
      releaseCollection();
      toast('当前歌曲没有可用的收藏到歌单入口');
      return;
    }
    for (let attempt = 0; attempt < 60; attempt++) {
      const dialog = native.collectionDialog();
      if (dialog) {
        attachCollection(dialog);
        return;
      }
      if (native.modalOpen()) { releaseCollection(false, false); update(); return; }
      await wait(80);
      if (disposed || !active || generation !== collectionGeneration) return;
    }
    releaseCollection();
    toast('歌单面板加载超时，请重试');
  };
  const chooseCollection = async (index) => {
    if (collectionBusy || collectionSong !== currentSong) return;
    const trackId = native.state().playing?.resourceTrackId;
    if (trackId && String(trackId) !== snapshot?.id) { releaseCollection(); return; }
    const row = collectionRows[index];
    if (!row?.isConnected) { syncCollection(); return; }
    const generation = collectionGeneration;
    const create = Boolean(row.querySelector('.add-icon'));
    collectionBusy = true;
    for (const control of ui.collectList.querySelectorAll('button')) control.disabled = true;
    setText(ui.collectStatus, create ? '正在打开原生新建歌单…' : '正在提交，等待网易云确认…');
    row.click();
    if (create) { releaseCollection(false, false); update(); return; }
    for (let attempt = 0; attempt < 30; attempt++) {
      await wait(200);
      if (disposed || generation !== collectionGeneration) return;
      syncCollection();
      if (ui.collectLayer.hidden) return;
      if (native.modalOpen(collectionNative)) { releaseCollection(false, false); update(); return; }
    }
    collectionBusy = false;
    for (const control of ui.collectList.querySelectorAll('button')) control.disabled = false;
    setText(ui.collectStatus, '尚未收到完成确认，请检查原站提示后重试');
  };
  const syncBackgroundStatus = () => {
    const status = reducedMotion.matches ? '系统已开启“减少动态效果”，背景保持静止'
      : !settings.motion ? '动态效果已关闭，背景保持静止'
      : document.hidden ? '页面在后台，背景流动已暂停'
      : !ui.scenes.some((scene) => scene.classList.contains('visible')) ? '封面未就绪，背景暂用静态底色'
      : ui.player.classList.contains('paused') ? '音乐已暂停，继续播放后背景恢复流动'
      : '封面色块正在流动';
    setText(ui.motionStatus, status);
  };
  const syncLyricStatus = () => {
    const status = snapshot?.wordTimed
      ? !settings.motion || reducedMotion.matches ? '已读取逐字时间轴 · 动态效果关闭，仅保留时间高亮' : '原生逐字时间轴 · 填亮 / 长音柔光已启用'
      : native.state()['async:lyric']?.isLoading ? '正在读取原站歌词时间轴…'
      : lines.length ? '原站暂无可用逐字时间轴 · 当前使用逐行歌词' : '等待歌曲歌词…';
    setText(ui.lyricStatus, status);
  };
  const applySettings = () => {
    ui.player.style.setProperty('--font', `${settings.font}px`);
    ui.player.style.setProperty('--shade', String(settings.shade / 100));
    ui.player.classList.toggle('still', !settings.motion || reducedMotion.matches);
    if (!settings.motion || reducedMotion.matches) {
      ui.player.classList.remove('entering');
      if (exiting) finishExit();
    }
    ui.player.classList.toggle('no-blur', !settings.blur);
    ui.player.classList.toggle('no-translation', !settings.translation);
    ui.player.classList.toggle('cover-only', settings.hideLyrics);
    if (!settings.motion || reducedMotion.matches || settings.hideLyrics) stopLyricTransition();
    ui.viewport.inert = settings.hideLyrics || !ui.collectLayer.hidden;
    ui.viewport.setAttribute('aria-hidden', String(settings.hideLyrics));
    const lyricButton = $('[data-action="lyrics"]');
    lyricButton.setAttribute('aria-pressed', String(!settings.hideLyrics));
    lyricButton.title = settings.hideLyrics ? '显示歌词' : '隐藏歌词';
    lyricButton.setAttribute('aria-label', lyricButton.title);
    for (const input of $$('[data-setting]')) {
      const key = input.dataset.setting;
      if (input.type === 'checkbox') input.checked = settings[key];
      else { input.value = settings[key]; fillRange(input); }
    }
    setText($('.font-value'), `${settings.font} px`);
    setText($('.shade-value'), `${settings.shade}%`);
    syncBackgroundStatus();
    syncLyricStatus();
    syncWordAnimation();
    requestAnimationFrame(() => { if (active) alignLyrics({ snap: true }); });
  };

  const setArt = (url) => {
    if (url === currentArt) return;
    currentArt = url;
    const generation = ++artGeneration;
    if (!url) {
      for (const image of ui.cover) image.classList.remove('visible');
      for (const scene of ui.scenes) scene.classList.remove('visible');
      syncBackgroundStatus();
      return;
    }
    const image = new Image();
    image.referrerPolicy = 'no-referrer';
    image.onload = () => {
      if (disposed || generation !== artGeneration) return;
      artSlot = 1 - artSlot;
      const slot = artSlot;
      ui.cover[slot].src = url;
      ui.scenes[slot].style.setProperty('--art', `url(${JSON.stringify(url)})`);
      requestAnimationFrame(() => {
        if (generation !== artGeneration) return;
        ui.cover[slot].classList.add('visible');
        ui.cover[1 - slot].classList.remove('visible');
        ui.scenes[slot].classList.add('visible');
        ui.scenes[1 - slot].classList.remove('visible');
        syncBackgroundStatus();
      });
    };
    image.onerror = () => {
      if (generation !== artGeneration) return;
      for (const item of ui.cover) item.classList.remove('visible');
      for (const scene of ui.scenes) scene.classList.remove('visible');
      syncBackgroundStatus();
    };
    image.src = url;
  };

  const lyricsSignature = (next) => JSON.stringify(next.map((line) => [line.time, line.main, line.sub, line.end, line.words]));
  const syncLyricEmpty = () => {
    const waiting = lyricTransition && snapshot?.lyricSource === lyricTransition.source;
    if (!snapshot || lines.length || snapshot.lyricLoading || outgoingLyrics || waiting || !snapshot.lyricEmptyReady) {
      lyricEmptySince = 0;
      ui.empty.hidden = true;
      return;
    }
    const now = performance.now();
    if (!lyricEmptySince || lyricEmptySong !== currentSong) {
      lyricEmptySong = currentSong;
      lyricEmptySince = now;
    }
    ui.empty.hidden = now - lyricEmptySince < 900;
    if (!ui.empty.hidden) lyricTransition = null;
  };
  const stopLyricTransition = () => {
    lyricEntryAnimation?.cancel();
    lyricExitAnimation?.cancel();
    lyricEntryAnimation = null;
    lyricExitAnimation = null;
    outgoingLyrics?.remove();
    outgoingLyrics = null;
    lyricTransition = null;
    syncLyricEmpty();
  };
  const beginLyricTransition = () => {
    const transform = getComputedStyle(ui.list).transform;
    stopLyricTransition();
    if (!active || disposed || document.hidden || settings.hideLyrics || !settings.motion || reducedMotion.matches) return;
    lyricTransition = { signature: lyricSignature, source: snapshot?.lyricSource };
    stopLyricAnimation();
    stopWordAnimation();
    if (ui.list.contains(shadow.activeElement)) ui.viewport.focus({ preventScroll: true });
    if (lyricNodes.length) {
      const outgoing = document.createElement('div');
      outgoing.className = 'lyric-track-outgoing';
      outgoing.inert = true;
      outgoing.setAttribute('aria-hidden', 'true');
      const frozenList = document.createElement('div');
      frozenList.className = 'lyric-list';
      frozenList.style.transform = transform;
      frozenList.append(...ui.list.childNodes);
      outgoing.append(frozenList);
      ui.viewport.insertBefore(outgoing, ui.list);
      outgoingLyrics = outgoing;
      const animation = outgoing.animate([
        { transform: 'translate3d(0, 0, 0)' },
        { transform: `translate3d(0, -${ui.viewport.clientHeight}px, 0)` },
      ], { duration: 420, easing: 'cubic-bezier(.4,0,.8,.2)', fill: 'forwards' });
      lyricExitAnimation = animation;
      animation.onfinish = () => {
        outgoing.remove();
        animation.cancel();
        if (lyricExitAnimation === animation) {
          lyricExitAnimation = null;
          outgoingLyrics = null;
          syncLyricEmpty();
        }
      };
    }
    rebuildLyrics([]);
  };
  const enterTrackLyrics = () => {
    if (!lyricTransition || !lines.length) return;
    lyricTransition = null;
    if (!active || disposed || document.hidden || settings.hideLyrics || !settings.motion || reducedMotion.matches) {
      stopLyricTransition();
      return;
    }
    const animation = ui.list.animate([
      { transform: `translate3d(0, ${ui.viewport.clientHeight}px, 0)` },
      { transform: 'translate3d(0, 0, 0)' },
    ], { duration: 540, easing: 'cubic-bezier(.16,1,.3,1)' });
    lyricEntryAnimation = animation;
    animation.onfinish = () => {
      if (lyricEntryAnimation === animation) lyricEntryAnimation = null;
    };
  };
  const rebuildLyrics = (next) => {
    const signature = lyricsSignature(next);
    if (signature === lyricSignature) return;
    lyricSignature = signature;
    stopLyricAnimation();
    stopWordAnimation();
    paintedWordLine = -1;
    wordNodes = [];
    lyricSprings = [];
    lyricNeedsSnap = true;
    lines = next;
    currentIndex = -2;
    browsedIndex = null;
    ui.follow.hidden = true;
    clearTimeout(browseTimer);
    const fragment = document.createDocumentFragment();
    lyricNodes = lines.map((line, index) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'lyric-line';
      element.dataset.line = String(index);
      element.tabIndex = -1;
      element.setAttribute('aria-label', `${timeLabel(line.time)} ${line.main}${line.sub ? `，${line.sub}` : ''}`);
      const main = document.createElement('span');
      main.className = 'lyric-main';
      main.setAttribute('aria-hidden', 'true');
      const segments = (line.words || []).map((word) => {
        const segment = document.createElement('span');
        segment.className = 'lyric-word';
        segment.textContent = word.text;
        main.append(segment);
        return { element: segment, fill: '', glow: '' };
      });
      wordNodes.push(segments);
      if (!segments.length) main.textContent = line.main || '· · ·';
      element.append(main);
      if (line.sub) {
        const translation = document.createElement('span');
        translation.className = 'translation';
        translation.textContent = line.sub;
        element.append(translation);
      }
      fragment.append(element);
      return element;
    });
    ui.list.replaceChildren(fragment);
    syncLyricEmpty();
  };

  const stopWordAnimation = () => {
    cancelAnimationFrame(wordFrame);
    wordFrame = 0;
  };
  const wordTime = (now = performance.now()) => {
    if (!wordClock) return finite(snapshot?.current);
    const elapsed = wordClock.playing ? Math.min((now - wordClock.at) / 1000, 1.2) * wordClock.rate : 0;
    let time = wordClock.time + Math.max(0, elapsed);
    if (wordMedia?.isConnected && Number.isFinite(wordMedia.currentTime)) {
      time = wordMedia.currentTime;
      if (wordClock.media === wordMedia && (time < wordClock.mediaTime - .08
        || (wordMedia.seeking && !wordClock.seeking))) wordClock.lastTime = time;
      wordClock.media = wordMedia;
      wordClock.mediaTime = time;
      wordClock.seeking = wordMedia.seeking;
    }
    wordClock.lastTime = clamp(Math.max(wordClock.lastTime, time), 0, snapshot?.duration || Infinity);
    return wordClock.lastTime;
  };
  const sampleWordClock = (reset = false) => {
    if (!snapshot?.wordTimed) return false;
    const playing = native.state().playing || {};
    const id = String(playing.resourceTrackId || playing.curTrack?.id || '');
    if (id && id !== snapshot.id) { stopWordAnimation(); return false; }
    const now = performance.now();
    const raw = finite(native.timeInput?.isConnected ? native.timeInput.value : snapshot.current);
    const running = typeof playing.playingState === 'number' ? playing.playingState === 2 : snapshot.playing;
    const rate = clamp(finite(playing.playingSpeed, 1), .25, 4);
    const changed = wordClock && raw !== wordClock.raw;
    const seek = wordSeekPending || (changed && (raw < wordClock.raw - .05
      || raw - wordClock.raw > Math.max(1.5, (now - wordClock.at) / 1000 * wordClock.rate + .5)));
    if (reset || !wordClock || seek) {
      wordClock = { raw, time: raw, lastTime: raw, at: now, playing: running, rate };
      wordSeekPending = false;
    } else if (changed || running !== wordClock.playing || rate !== wordClock.rate) {
      const time = Math.max(wordTime(now), changed ? raw : 0);
      Object.assign(wordClock, { raw, time, at: now, playing: running, rate });
    }
    return true;
  };
  const wordLineAt = (time) => {
    let low = 0;
    let high = lines.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (lines[middle].time <= time) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  };
  const paintWordLine = (index, time) => {
    const segments = wordNodes[index];
    if (!segments?.length) return;
    const motion = settings.motion && !reducedMotion.matches;
    lines[index].words.forEach((word, position) => {
      const segment = segments[position];
      const duration = word.end - word.start;
      const progress = duration > 0 ? clamp((time - word.start) / duration, 0, 1) : Number(time >= word.start);
      const singing = duration > 0 && time >= word.start && time < word.end;
      const fill = `${(progress * 100).toFixed(2)}%`;
      if (fill !== segment.fill) { segment.element.style.setProperty('--word-fill', fill); segment.fill = fill; }
      const glow = singing && motion ? Math.sin(Math.PI * progress) * (duration >= .8 ? .22 : .08) : 0;
      const glowValue = `${glow.toFixed(3)}em`;
      if (segment.glow !== glowValue) {
        segment.glow = glowValue;
        segment.element.style.setProperty('--word-glow', glowValue);
      }
      segment.element.classList.toggle('singing', singing);
    });
  };
  const paintWords = () => {
    const time = wordTime();
    const index = wordLineAt(time);
    if (paintedWordLine !== index) {
      paintWordLine(paintedWordLine, time);
      paintedWordLine = index;
    }
    updateLyricIndex(index);
    paintWordLine(index, time);
  };
  const animateWords = () => {
    wordFrame = 0;
    if (!active || disposed || document.hidden || settings.hideLyrics || !snapshot?.wordTimed) return;
    const id = native.state().playing?.resourceTrackId;
    if (id && String(id) !== snapshot.id) return;
    paintWords();
    if (wordClock?.playing && settings.motion && !reducedMotion.matches) wordFrame = requestAnimationFrame(animateWords);
  };
  const syncWordAnimation = () => {
    if (!active || disposed || document.hidden || settings.hideLyrics || !snapshot?.wordTimed) { stopWordAnimation(); return; }
    if (!sampleWordClock()) return;
    paintWords();
    if (wordClock.playing && settings.motion && !reducedMotion.matches) {
      if (!wordFrame) wordFrame = requestAnimationFrame(animateWords);
    } else stopWordAnimation();
  };

  const stopLyricAnimation = () => {
    cancelAnimationFrame(lyricFrame);
    lyricFrame = 0;
    lyricFrameAt = 0;
  };
  const paintLyric = (index) => {
    const spring = lyricSprings[index];
    const position = spring.position.toFixed(2);
    if (position === spring.rendered) return;
    spring.rendered = position;
    lyricNodes[index].style.transform = `translateY(${position}px)`;
  };
  const animateLyrics = (now) => {
    lyricFrame = 0;
    if (!active || disposed || document.hidden || ui.player.classList.contains('cover-only')) {
      lyricFrameAt = 0;
      return;
    }
    const seconds = lyricFrameAt ? Math.min((now - lyricFrameAt) / 1000, .1) : 0;
    lyricFrameAt = now;
    let moving = false;
    for (let i = 0; i < lyricSprings.length; i++) {
      moving = lyricSprings[i].advance(seconds) || moving;
      paintLyric(i);
    }
    if (moving) lyricFrame = requestAnimationFrame(animateLyrics);
    else lyricFrameAt = 0;
  };
  const startLyricAnimation = () => {
    if (lyricFrame || !active || disposed || document.hidden || ui.player.classList.contains('cover-only')) return;
    lyricFrameAt = performance.now();
    lyricFrame = requestAnimationFrame(animateLyrics);
  };
  const alignLyrics = ({ snap = false, stagger = false } = {}) => {
    if (disposed || !lyricNodes.length) return;
    const target = clamp(browsedIndex ?? Math.max(currentIndex, 0), 0, lyricNodes.length - 1);
    const metrics = lyricNodes.map((node) => ({ top: node.offsetTop, height: node.offsetHeight }));
    const height = ui.viewport.clientHeight;
    const shift = height * .5 - metrics[target].top - metrics[target].height / 2;
    const immediate = snap || lyricNeedsSnap || reducedMotion.matches || !settings.motion || !active || document.hidden
      || ui.player.classList.contains('cover-only');
    const interval = clamp((lines[target].time - finite(lines[target - 1]?.time, lines[target].time - .8)) * 1000, 100, 800);
    const dynamic = stagger && target > 0;
    const stiffness = dynamic ? 170 + 50 * ((800 - interval) / 700) ** .2 : 90;
    const damping = dynamic ? 2 * Math.sqrt(stiffness * .9) * .68 : 15;
    const maxDelay = Math.min(.24, interval / 1000 * .45);
    let delay = 0;
    let increment = .05;
    for (let i = 0; i < lyricNodes.length; i++) {
      const distance = Math.abs(i - target);
      const element = lyricNodes[i];
      const spring = lyricSprings[i] ||= new LyricSpring(shift);
      if (immediate) spring.snap(shift);
      else spring.move(shift, stagger ? Math.min(delay, maxDelay) : 0, stiffness, damping);
      paintLyric(i);
      if (metrics[i].top + shift + metrics[i].height > 0) {
        delay += increment;
        if (i >= target) increment /= 1.05;
      }
      const blur = browsedIndex === null ? Math.min(distance + (i < target ? 1 : 0), 5) : 0;
      element.style.setProperty('--blur', `${i === currentIndex ? 0 : blur}px`);
      element.style.setProperty('--opacity', String(i === currentIndex ? 1 : Math.max(.32, .62 - distance * .045)));
      element.classList.toggle('current', i === currentIndex);
      element.tabIndex = i === target ? 0 : -1;
      if (i === currentIndex) element.setAttribute('aria-current', 'true');
      else element.removeAttribute('aria-current');
    }
    lyricNeedsSnap = false;
    if (immediate) stopLyricAnimation();
    else startLyricAnimation();
  };

  const updateLyricIndex = (index) => {
    if (index === currentIndex) return;
    currentIndex = index;
    alignLyrics({
      stagger: browsedIndex === null,
    });
  };
  const sampleNativeLyrics = () => {
    if (!active || disposed || document.hidden) return;
    if (snapshot?.wordTimed) {
      if (sampleWordClock()) {
        paintWords();
        if (!wordFrame && wordClock.playing && settings.motion && !reducedMotion.matches) wordFrame = requestAnimationFrame(animateWords);
        else if (!wordClock.playing) stopWordAnimation();
      }
      return;
    }
    const node = native.page?.querySelector('#mod_pc_lyric_record li.current[data-time]');
    if (!node) return;
    const time = Number(node.dataset.time);
    const main = text(node.querySelector('p') || node);
    const index = lines.findIndex((line) => Math.abs(line.time - time) < .001 && line.main === main);
    if (index >= 0) updateLyricIndex(index);
  };
  const stopLyricSampler = () => {
    stopWordAnimation();
    wordSeekPending = false;
    wordClock = null;
    wordMedia = null;
    clearInterval(lyricSampler);
    lyricSampler = 0;
  };
  const startLyricSampler = () => {
    if (lyricSampler || !active || document.hidden || disposed || ui.player.classList.contains('cover-only')) return;
    sampleNativeLyrics();
    lyricSampler = setInterval(sampleNativeLyrics, 60);
  };

  const follow = () => {
    browsedIndex = null;
    ui.follow.hidden = true;
    clearTimeout(browseTimer);
    alignLyrics({ stagger: true });
  };
  const browse = (delta) => {
    if (!active || ui.player.classList.contains('cover-only') || !lines.length) return;
    browsedIndex = clamp((browsedIndex ?? Math.max(0, currentIndex)) + delta, 0, lines.length - 1);
    ui.follow.hidden = false;
    alignLyrics();
    clearTimeout(browseTimer);
    browseTimer = setTimeout(follow, 4000);
  };

  const restoreAria = () => {
    if (!activePage) return;
    if (originalAria === null) activePage.removeAttribute('aria-hidden');
    else activePage.setAttribute('aria-hidden', originalAria);
    activePage = null;
  };
  const finishExit = () => {
    clearTimeout(exitTimer);
    exitTimer = 0;
    exitAnimation?.cancel();
    exitAnimation = null;
    exiting = false;
    ui.player.hidden = true;
    ui.player.inert = false;
    ui.entry.hidden = false;
    if (exitRestoreFocus && originalFocus?.isConnected) originalFocus.focus({ preventScroll: true });
    originalFocus = null;
    if (ownedFullscreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    ownedFullscreen = false;
  };
  const closeOverlay = (restoreFocus = true, animate = true) => {
    cancelAnimationFrame(contentFrame);
    contentFrame = 0;
    if (exiting) { if (!animate) finishExit(); return; }
    if (!active) return;
    releaseCollection(true, false);
    closeMenus();
    ++modeGeneration;
    ++volumeGeneration;
    volumePreparing = false;
    volumeTarget = null;
    active = false;
    stopLyricTransition();
    stopLyricAnimation();
    stopLyricSampler();
    lyricNeedsSnap = true;
    const transform = getComputedStyle(ui.player).transform;
    ui.player.classList.remove('entering');
    exiting = true;
    exitRestoreFocus = restoreFocus;
    ui.player.inert = true;
    ui.settings.hidden = true;
    ui.player.classList.add('still');
    clearTimeout(browseTimer);
    clearTimeout(volumeTimer);
    native.hoverVolume(false);
    restoreAria();
    if (shadow.activeElement) shadow.activeElement.blur();
    if (animate && settings.motion && !reducedMotion.matches && !document.hidden) {
      exitAnimation = ui.player.animate([{ transform }, { transform: 'translate3d(0, 100%, 0)' }],
        { duration: 300, easing: 'cubic-bezier(.4,0,.8,.2)', fill: 'forwards' });
      exitAnimation.onfinish = finishExit;
      exitTimer = setTimeout(finishExit, 360);
    } else {
      finishExit();
    }
  };
  const openOverlay = () => {
    if (active) return;
    active = true;
    originalFocus = document.activeElement;
    activePage = native.page;
    originalAria = activePage?.getAttribute('aria-hidden') ?? null;
    if (activePage?.contains(host)) activePage = null;
    else activePage?.setAttribute('aria-hidden', 'true');
    ui.player.classList.toggle('entering', settings.motion && !reducedMotion.matches);
    ui.player.hidden = false;
    ui.entry.hidden = true;
    applySettings();
    requestAnimationFrame(() => {
      if (!active || disposed) return;
      (ui.play.disabled ? $('[data-action="close"]') : ui.play).focus({ preventScroll: true });
      alignLyrics({ snap: true });
      startLyricSampler();
    });
  };

  ui.player.addEventListener('animationend', (event) => {
    if (event.target === ui.player && event.animationName === 'player-slide-in') ui.player.classList.remove('entering');
  });

  const pageObserver = new MutationObserver((records) => {
    if (disposed) return;
    if (!observedPage?.isConnected || records.some((record) => record.type === 'childList')) {
      bindNativeSignals();
      scheduleActivation();
      return;
    }
    const display = observedPage.style.display;
    const pageState = native.state()['page:vinylPage']?.pageState;
    if (display !== pageDisplay || !['opening', 'opened', 'closing', 'closed'].includes(pageState)
      || records.some((record) => record.attributeName !== 'style')) scheduleActivation();
    pageDisplay = display;
  });
  const discoveryObserver = new MutationObserver(() => {
    if (disposed) return;
    bindNativeSignals();
    if (observedPage) scheduleActivation();
  });
  const dialogVisibilityObserver = new MutationObserver(() => scheduleActivation());
  const bindDialogSignals = () => {
    dialogVisibilityObserver.disconnect();
    const targets = new Set();
    for (const dialog of document.querySelectorAll(BLOCKING_DIALOG)) {
      for (let element = dialog; element && element !== document.body; element = element.parentElement) {
        if (targets.has(element)) break;
        targets.add(element);
      }
    }
    for (const element of targets) {
      dialogVisibilityObserver.observe(element, {
        attributes: true, attributeFilter: ['style', 'class', 'hidden', 'aria-modal'],
      });
    }
  };
  const dialogTreeObserver = new MutationObserver((records) => {
    if (disposed) return;
    const changed = records.some((record) => [...record.addedNodes, ...record.removedNodes].some((node) =>
      node.nodeType === Node.ELEMENT_NODE && (node.matches(BLOCKING_DIALOG) || node.querySelector(BLOCKING_DIALOG))));
    if (!changed) return;
    bindDialogSignals();
    scheduleActivation();
  });
  const stateSignature = (state) => JSON.stringify([
    state['page:vinylPage']?.pageState, state.playing?.resourceTrackId, state.playing?.resourceName,
  ]);
  const bindNativeSignals = () => {
    const page = native.findPage();
    if (page !== observedPage) {
      if (active) closeOverlay(false, false);
      pageObserver.disconnect();
      observedPage = page;
      pageDisplay = page?.style.display || '';
      if (page) {
        if (!native.store) native.lastStoreSearch = -Infinity;
        discoveryObserver.disconnect();
        discoveringPage = false;
        pageObserver.observe(page, { attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
        if (page.parentElement) pageObserver.observe(page.parentElement, { childList: true });
      }
    }
    if (!page && !discoveringPage) {
      discoveryObserver.observe(document.body, { childList: true, subtree: true });
      discoveringPage = true;
    }
    const state = native.state();
    if (native.store !== observedStore) {
      unsubscribeStore?.();
      unsubscribeStore = null;
      observedStore = native.store;
      nativeSignature = stateSignature(state);
      if (typeof observedStore?.subscribe === 'function') {
        unsubscribeStore = observedStore.subscribe(() => {
          if (disposed) return;
          const signature = stateSignature(native.state());
          if (signature === nativeSignature) return;
          nativeSignature = signature;
          scheduleActivation(true);
        });
      }
    }
  };
  const scheduleActivation = (hydrate = false) => {
    if (disposed) return;
    hydrationRequested ||= hydrate;
    if (activationFrame) return;
    activationFrame = requestAnimationFrame(() => {
      activationFrame = 0;
      const wasActive = active;
      const hydrateContent = hydrationRequested;
      hydrationRequested = false;
      update(true);
      if (active && (!wasActive || hydrateContent) && !contentFrame) {
        contentFrame = requestAnimationFrame(() => {
          contentFrame = 0;
          update();
        });
      }
    });
  };

  const refresh = (visibilityOnly = false) => {
    if (disposed || document.hidden) return;
    bindNativeSignals();
    const open = native.isOpen();
    ui.entry.hidden = active || exiting;
    if (!ui.collectLayer.hidden && !collectionNative) {
      const dialog = native.collectionDialog();
      if (dialog) attachCollection(dialog);
    }
    if (collectionNative) syncCollection();
    if (native.modalOpen(collectionNative)) {
      if (!ui.collectLayer.hidden) releaseCollection(false, false);
      closeOverlay(false, false);
      ui.entry.hidden = true;
      return;
    }
    if (!open || !settings.enabled) {
      closeOverlay();
      return;
    }
    if (exiting) return;
    if (!active) {
      const playing = native.state().playing || {};
      const title = playing.resourceName || text(native.page?.querySelector('[class*="TrackTitleContainer_"] .title'));
      if (title !== ui.title.textContent || (playing.resourceTrackId && String(playing.resourceTrackId) !== snapshot?.id)) {
        snapshot = null;
        currentSong = '';
        rebuildLyrics([]);
        setArt('');
      }
      setText(ui.title, title || '正在读取歌曲…');
      setText(ui.artist, playing.resourceArtists?.map((artist) => artist.name).filter(Boolean).join('、') || '网易云音乐');
      if (playing.resourceCoverUrl) setArt(imageURL(playing.resourceCoverUrl));
      for (const control of $$('[data-action="play"], [data-action="prev"], [data-action="next"], [data-action="like"], [data-action="collect"], [data-action="shuffle"], [data-action="repeat"], [data-action="mute"], .seek, .volume')) control.disabled = true;
      openOverlay();
    }
    if (visibilityOnly) return;
    const next = native.snapshot();
    if (!next.title) {
      return;
    }
    const resetWordClock = !snapshot || snapshot.id !== next.id;
    const song = `${next.id}|${next.title}|${next.artist}`;
    if (song !== currentSong) {
      if (!ui.collectLayer.hidden) releaseCollection();
      if (currentSong && resetWordClock) beginLyricTransition();
      currentSong = song;
      lyricSignature = '';
      currentIndex = -2;
      ui.viewport.scrollTop = 0;
    }
    if (lyricTransition && (next.lyricLoading || (lyricsSignature(next.lines) === lyricTransition.signature
      && next.lyricSource === lyricTransition.source))) {
      next.lines = [];
      next.wordTimed = false;
      next.nativeIndex = -1;
    }
    snapshot = next;
    setText(ui.title, next.title);
    ui.title.title = next.title;
    setText(ui.artist, next.artist || next.album || '网易云音乐');
    ui.artist.title = [next.artist, next.album].filter(Boolean).join(' · ');
    setArt(next.cover);
    rebuildLyrics(next.lines);
    if (next.wordTimed) {
      const media = Array.from(document.querySelectorAll('audio, video')).filter((element) =>
        element.readyState >= 2 && !element.ended && Number.isFinite(element.duration)
        && Math.abs(element.duration - next.duration) < 1.5 && Math.abs(element.currentTime - next.current) < 2
        && (!next.playing || !element.paused));
      wordMedia = media.length === 1 ? media[0] : null;
      sampleWordClock(resetWordClock);
    } else {
      stopWordAnimation();
      wordClock = null;
      wordMedia = null;
    }
    syncLyricStatus();
    setText(ui.empty.querySelector('span'), next.lyricEmpty);
    syncLyricEmpty();
    ui.player.classList.toggle('paused', !next.playing);
    syncBackgroundStatus();
    setIcon(ui.play, next.playing ? 'pause' : 'play');
    ui.play.setAttribute('aria-label', next.playing ? '暂停' : '播放');
    ui.like.setAttribute('aria-pressed', String(next.liked));
    ui.like.setAttribute('aria-label', next.liked ? '取消喜欢' : '喜欢这首歌');
    const modeLabel = modes[next.mode]?.label || '原生特殊播放模式';
    setIcon(ui.repeat, next.mode === 'playOneCycle' ? 'repeatOne' : next.mode === 'playOrder' ? 'order' : 'repeat');
    ui.repeat.title = `当前：${modeLabel} · 选择循环模式`;
    ui.repeat.setAttribute('aria-label', ui.repeat.title);
    ui.repeat.setAttribute('aria-pressed', String(['playCycle', 'playOneCycle'].includes(next.mode)));
    ui.shuffle.setAttribute('aria-pressed', String(next.mode === 'playRandom'));
    ui.shuffle.title = next.mode === 'playRandom' ? '关闭随机播放' : '开启随机播放';
    ui.shuffle.setAttribute('aria-label', ui.shuffle.title);
    const canMode = native.enabled(native.control('mode')) && next.mode !== 'playFm';
    ui.shuffle.disabled = !canMode || modeBusy;
    ui.repeat.disabled = !canMode || modeBusy;
    for (const control of $$('[data-mode]')) {
      control.setAttribute('aria-checked', String(control.dataset.mode === next.mode));
      control.disabled = !canMode || modeBusy;
    }
    for (const action of ['play', 'prev', 'next', 'like', 'collect']) {
      const element = native.control(action);
      for (const control of $$(`[data-action="${action}"]`)) {
        control.disabled = !native.enabled(element) || (action === 'like' && likeBusy);
      }
    }
    ui.like.classList.toggle('pending', likeBusy);
    ui.like.setAttribute('aria-busy', String(likeBusy));
    ui.seek.disabled = !next.canSeek;
    if (!seekDragging) {
      ui.seek.max = String(next.duration || 100);
      ui.seek.value = String(next.current);
      fillRange(ui.seek);
      setText(ui.elapsed, timeLabel(next.current));
      ui.seek.setAttribute('aria-valuetext', `${timeLabel(next.current)} / ${timeLabel(next.duration)}`);
    }
    setText(ui.remaining, showRemaining ? `−${timeLabel(next.duration - next.current)}` : timeLabel(next.duration));
    ui.volume.disabled = !next.canVolume;
    if (volumeTarget && Number.isFinite(next.volume)) {
      if (Math.abs(next.volume - volumeTarget.value) <= .015) volumeTarget = null;
      else if (performance.now() > volumeTarget.until) {
        volumeTarget = null;
        toast('网易云未确认音量调整，已恢复实际音量');
      }
    }
    if (!volumeDragging && !volumeTarget && Number.isFinite(next.volume)) {
      ui.volume.value = String(next.volume);
      fillRange(ui.volume);
    }
    ui.volume.setAttribute('aria-valuetext', `${Math.round(finite(ui.volume.value) * 100)}%`);
    setText(ui.volumeValue, `${Math.round(finite(ui.volume.value) * 100)}%`);
    setIcon(ui.mute, next.volume === 0 ? 'mute' : 'volume');
    ui.mute.disabled = !next.canVolume;
    if (next.wordTimed) syncWordAnimation();
    else {
      let index = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].time <= next.current + .05) index = i;
        else break;
      }
      if (next.nativeIndex >= 0) index = next.nativeIndex;
      updateLyricIndex(index);
    }
    enterTrackLyrics();
    openOverlay();
  };

  const update = (visibilityOnly = false) => {
    native.controls = new Map();
    try { refresh(visibilityOnly); } catch (error) {
      settings.enabled = false;
      closeOverlay(true, false);
      console.warn('[batter-webplayer] 页面适配失败，已保留网易云原界面', error);
      toast('页面结构暂不兼容，已还原网易云界面');
    } finally {
      native.controls = null;
    }
  };

  const nativeAction = (action) => {
    if (!native.click(action)) toast('原生控件暂不可用，请还原网易云界面操作');
    setTimeout(update, 80);
  };
  const changeMode = async (target) => {
    if (modeBusy || !modes[target] || !active) return;
    const generation = ++modeGeneration;
    modeBusy = true;
    closeMenus();
    update();
    try {
      const seen = new Set();
      for (let step = 0; step < 6; step++) {
        if (disposed || !active || generation !== modeGeneration) return;
        const before = native.mode();
        if (before === target) {
          toast(`已切换为${modes[target].label}`);
          return;
        }
        if (!before || before === 'playFm' || seen.has(before)) break;
        seen.add(before);
        if (!native.click('mode')) break;
        for (let attempt = 0; attempt < 12; attempt++) {
          await wait(80);
          if (disposed || !active || generation !== modeGeneration) return;
          const actual = native.state().playing?.playingMode;
          if (native.mode() !== before && (!actual || actual === native.mode())) break;
        }
      }
      toast('原站当前场景不支持该模式，已保留实际播放模式');
    } finally {
      modeBusy = false;
      if (!disposed) update();
    }
  };
  const toggleLike = async () => {
    if (likeBusy || !snapshot || !active) return;
    const song = currentSong;
    const expected = !snapshot.liked;
    if (!native.click('like')) {
      toast('当前歌曲没有可用的喜欢入口');
      return;
    }
    likeBusy = true;
    update();
    try {
      for (let attempt = 0; attempt < 24; attempt++) {
        await wait(250);
        if (disposed || !active || currentSong !== song) return;
        update();
        if (snapshot?.liked === expected) {
          toast(expected ? '已添加到我喜欢的音乐' : '已取消喜欢');
          return;
        }
      }
      toast('未收到喜欢状态更新，请检查登录状态或网络后重试');
    } finally {
      likeBusy = false;
      if (!disposed) update();
    }
  };
  const seekTo = (value) => {
    if (!snapshot?.canSeek) return;
    const focus = shadow.activeElement;
    if (!native.setSlider('seek', clamp(value, 0, snapshot.duration))) {
      toast('进度控件未匹配，请还原网易云界面调整');
    } else wordSeekPending = true;
    focus?.focus({ preventScroll: true });
    follow();
    setTimeout(update, 150);
  };
  const setVolume = (value, immediate = false) => {
    value = clamp(value, 0, 1);
    ui.volume.value = String(value);
    fillRange(ui.volume);
    setText(ui.volumeValue, `${Math.round(value * 100)}%`);
    ui.volume.setAttribute('aria-valuetext', `${Math.round(value * 100)}%`);
    clearTimeout(volumeTimer);
    volumeTarget = { value, until: performance.now() + 2500 };
    const commit = async () => {
      if (!active || disposed) return;
      if (volumePreparing) return;
      const generation = volumeGeneration;
      if (!native.slider('volume')) {
        volumePreparing = true;
        native.hoverVolume(true);
        for (let attempt = 0; attempt < 10 && !native.slider('volume'); attempt++) {
          await wait(80);
          if (disposed || !active || generation !== volumeGeneration) return;
        }
        volumePreparing = false;
      }
      if (!volumeTarget) return;
      const target = volumeTarget.value;
      if (!native.setSlider('volume', target)) {
        volumeTarget = null;
        toast('原生音量控件未加载，暂时无法调整');
        update();
        return;
      }
      volumeCommitAt = performance.now();
      volumeTarget.until = performance.now() + 1600;
      if (!volumeDragging) native.hoverVolume(false);
    };
    if (immediate) commit();
    else volumeTimer = setTimeout(commit, Math.max(0, 55 - (performance.now() - volumeCommitAt)));
  };
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        ownedFullscreen = false;
      } else {
        await document.documentElement.requestFullscreen();
        ownedFullscreen = true;
      }
    } catch {
      toast('浏览器未允许全屏，可以使用 F11');
    }
  };
  const restore = () => {
    settings.enabled = false;
    save();
    closeOverlay();
    toast('已还原网易云界面，点击右下角 batter-webplayer 视图重新开启');
  };

  shadow.addEventListener('click', (event) => {
    const collectionRow = event.target.closest('[data-collection-row]');
    if (collectionRow && !collectionRow.disabled) { chooseCollection(Number(collectionRow.dataset.collectionRow)); return; }
    if (event.target === ui.collectLayer) { releaseCollection(); return; }
    const mode = event.target.closest('[data-mode]');
    if (mode && !mode.disabled) { changeMode(mode.dataset.mode); return; }
    const line = event.target.closest('[data-line]');
    if (line) {
      const item = lines[Number(line.dataset.line)];
      if (item) seekTo(item.time);
      return;
    }
    const control = event.target.closest('[data-action]');
    if (!control || control.disabled) return;
    const action = control.dataset.action;
    if (['play', 'prev', 'next'].includes(action)) nativeAction(action);
    else if (action === 'collect') openCollection();
    else if (action === 'collect-close') releaseCollection();
    else if (action === 'collect-native') {
      if (collectionNative) { releaseCollection(false, false); closeOverlay(false, false); }
      else toast('请等待原生歌单面板加载');
    }
    else if (action === 'like') toggleLike();
    else if (action === 'shuffle') {
      const mode = native.mode();
      if (mode !== 'playRandom' && modes[mode]) previousMode = mode;
      changeMode(mode === 'playRandom' ? previousMode : 'playRandom');
    } else if (action === 'repeat') {
      const menu = ui.modeMenu;
      const opening = menu.hidden;
      closeMenus();
      ui.settings.hidden = true;
      menu.hidden = !opening;
      control.setAttribute('aria-expanded', String(opening));
      if (opening) menu.querySelector('button[aria-checked="true"]:not(:disabled), button:not(:disabled)')?.focus();
    }
    else if (action === 'enable') {
      settings.enabled = true;
      save();
      update();
      if (!active) toast('先播放一首歌，再点击网易云底栏的歌曲封面打开播放页');
    } else if (action === 'restore') restore();
    else if (action === 'close') {
      if (native.control('close')) {
        native.click('close');
        closeOverlay();
      } else restore();
    } else if (action === 'settings') {
      closeMenus();
      ui.settings.hidden = !ui.settings.hidden;
      $('[data-action="settings"]').setAttribute('aria-expanded', String(!ui.settings.hidden));
      if (!ui.settings.hidden) ui.settings.querySelector('button').focus();
      else $('[data-action="settings"]').focus();
    } else if (action === 'lyrics') {
      const hidden = settings.hideLyrics = !settings.hideLyrics;
      applySettings();
      save();
      if (hidden) {
        stopLyricAnimation();
        stopLyricSampler();
      } else requestAnimationFrame(() => {
        if (!active || disposed) return;
        alignLyrics({ snap: true });
        startLyricSampler();
      });
    } else if (action === 'fullscreen') toggleFullscreen();
    else if (action === 'follow') follow();
    else if (action === 'remaining') {
      showRemaining = !showRemaining;
      update();
    } else if (action === 'mute') {
      const volume = finite(ui.volume.value);
      if (volume > 0) { lastVolume = volume; setVolume(0, true); }
      else setVolume(lastVolume || .5, true);
    } else if (action === 'reset') {
      settings = { ...defaults };
      applySettings();
      save();
    }
  });

  shadow.addEventListener('input', (event) => {
    const input = event.target;
    if (input.matches('[data-setting]')) {
      const key = input.dataset.setting;
      settings[key] = input.type === 'checkbox' ? input.checked : Number(input.value);
      applySettings();
      save();
    } else if (input === ui.seek) {
      seekDragging = true;
      fillRange(input);
      setText(ui.elapsed, timeLabel(input.value));
    } else if (input === ui.volume) {
      volumeDragging = true;
      setVolume(Number(input.value));
    }
  });
  shadow.addEventListener('change', (event) => {
    if (event.target === ui.seek) {
      seekDragging = false;
      seekTo(Number(ui.seek.value));
    } else if (event.target === ui.volume) {
      volumeDragging = false;
      setVolume(Number(ui.volume.value), true);
    }
  });
  shadow.addEventListener('pointerdown', (event) => {
    if (event.target === ui.seek) seekDragging = true;
    if (event.target === ui.volume) volumeDragging = true;
    if (!ui.settings.hidden && !event.composedPath().includes(ui.settings)
      && !event.target.closest('[data-action="settings"]')) ui.settings.hidden = true;
    if (!event.composedPath().includes(ui.modeMenu)
      && !event.target.closest('[data-action="repeat"]')) closeMenus();
  });
  const endDrag = () => {
    setTimeout(() => { seekDragging = false; volumeDragging = false; }, 0);
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  $('.volume-control').addEventListener('pointerenter', () => native.hoverVolume(true));
  $('.volume-control').addEventListener('pointerleave', () => {
    if (!volumeDragging) native.hoverVolume(false);
  });
  $('.volume-control').addEventListener('wheel', (event) => {
    if (!active || ui.volume.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    setVolume(finite(ui.volume.value) + (event.deltaY > 0 ? -.03 : .03));
  }, { passive: false });

  let wheelAt = 0;
  ui.viewport.addEventListener('wheel', (event) => {
    if (!active || !lines.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (performance.now() - wheelAt < 100 || Math.abs(event.deltaY) < 2) return;
    wheelAt = performance.now();
    browse(event.deltaY > 0 ? 1 : -1);
  }, { passive: false });
  let touchY = null;
  ui.viewport.addEventListener('touchstart', (event) => {
    touchY = event.touches[0]?.clientY ?? null;
  }, { passive: true });
  ui.viewport.addEventListener('touchmove', (event) => {
    if (touchY === null) return;
    const y = event.touches[0]?.clientY;
    if (y === undefined || Math.abs(touchY - y) < 35) return;
    browse(touchY > y ? 1 : -1);
    touchY = y;
  }, { passive: true });

  const onKey = (event) => {
    if (!active || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (native.modalOpen(collectionNative)) return;
    const target = event.composedPath()[0];
    if (!ui.collectLayer.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        releaseCollection();
      } else if (event.key === 'Tab') {
        const controls = Array.from(ui.collectDialog.querySelectorAll('button:not(:disabled)'));
        const index = controls.indexOf(shadow.activeElement);
        if ((event.shiftKey && index <= 0) || (!event.shiftKey && (index < 0 || index === controls.length - 1))) {
          event.preventDefault();
          controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
        }
        event.stopImmediatePropagation();
      } else if ([' ', 'Enter', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
        event.stopImmediatePropagation();
      }
      return;
    }
    const menu = !ui.modeMenu.hidden ? ui.modeMenu : null;
    if (event.key === 'Tab' && event.composedPath().includes(host)) {
      const scope = menu || (ui.settings.hidden ? ui.player : ui.settings);
      const focusable = Array.from(scope.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]'))
        .filter((element) => element.getClientRects().length && element.tabIndex >= 0
          && !element.closest('[inert]') && getComputedStyle(element).visibility !== 'hidden');
      const index = focusable.indexOf(shadow.activeElement);
      if (focusable.length && ((event.shiftKey && index <= 0) || (!event.shiftKey && index === focusable.length - 1))) {
        event.preventDefault();
        focusable[event.shiftKey ? focusable.length - 1 : 0].focus();
      }
      return;
    }
    if (menu && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const items = Array.from(menu.querySelectorAll('button:not(:disabled)'));
      const index = items.indexOf(shadow.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
      return;
    }
    if (event.key === 'Enter' && target?.closest?.('button')) {
      event.stopImmediatePropagation();
      return;
    }
    if (event.key !== 'Escape' && target?.matches?.('input, textarea, select, [contenteditable="true"]')) {
      if (event.composedPath().includes(host)) event.stopImmediatePropagation();
      return;
    }
    if (menu && !['Escape', ' ', 'Enter'].includes(event.key)) return;
    if (!ui.settings.hidden && event.key !== 'Escape') return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (menu) {
        closeMenus();
        ui.repeat.focus();
      } else if (!ui.settings.hidden) {
        ui.settings.hidden = true;
        $('[data-action="settings"]').focus();
      } else if (!document.fullscreenElement) {
        if (native.control('close')) { native.click('close'); closeOverlay(); }
        else restore();
      }
    } else if (event.code === 'Space') {
      if (target?.closest?.('button')) {
        event.stopImmediatePropagation();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) nativeAction('play');
    } else if (event.key.toLowerCase() === 'f') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) toggleFullscreen();
    } else if (['ArrowUp', 'ArrowDown'].includes(event.key) && event.composedPath().includes(ui.viewport)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      browse(event.key === 'ArrowDown' ? 1 : -1);
      if (target?.matches?.('[data-line]')) lyricNodes[browsedIndex]?.focus({ preventScroll: true });
    } else if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      seekTo(finite(snapshot?.current) + (event.key === 'ArrowRight' ? 5 : -5));
    }
  };
  window.addEventListener('keydown', onKey, true);

  const onFullscreen = () => {
    const container = document.fullscreenElement || document.body;
    if (activePage && (activePage === container || activePage.contains(container))) restoreAria();
    if (container !== host && host.parentElement !== container) container.append(host);
    if (!document.fullscreenElement) ownedFullscreen = false;
    requestAnimationFrame(() => { if (active) alignLyrics({ snap: true }); });
  };
  document.addEventListener('fullscreenchange', onFullscreen);
  const resizeObserver = new ResizeObserver(() => { if (active) alignLyrics({ snap: true }); });
  resizeObserver.observe(ui.viewport);
  resizeObserver.observe(ui.list);
  reducedMotion.addEventListener('change', applySettings);
  const onVisibility = () => {
    ui.player.classList.toggle('suspended', document.hidden);
    syncBackgroundStatus();
    if (document.hidden) {
      if (exiting) finishExit();
      stopLyricTransition();
      stopLyricAnimation();
      stopLyricSampler();
      lyricNeedsSnap = true;
    }
    update();
    if (!document.hidden && active) {
      alignLyrics({ snap: true });
      startLyricSampler();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  const interval = setInterval(update, 350);
  const dispose = (event) => {
    if (event.persisted) return;
    disposed = true;
    ++modeGeneration;
    ++volumeGeneration;
    ++artGeneration;
    clearTimeout(exitTimer);
    exitAnimation?.cancel();
    releaseCollection(true, false);
    collectionStyle.remove();
    clearInterval(interval);
    cancelAnimationFrame(activationFrame);
    cancelAnimationFrame(contentFrame);
    pageObserver.disconnect();
    discoveryObserver.disconnect();
    dialogTreeObserver.disconnect();
    dialogVisibilityObserver.disconnect();
    unsubscribeStore?.();
    unsubscribeStore = null;
    stopLyricTransition();
    stopLyricAnimation();
    stopLyricSampler();
    clearTimeout(toastTimer);
    clearTimeout(browseTimer);
    clearTimeout(volumeTimer);
    for (const [timer, resolve] of waits) { clearTimeout(timer); resolve(); }
    waits.clear();
    resizeObserver.disconnect();
    reducedMotion.removeEventListener('change', applySettings);
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('fullscreenchange', onFullscreen);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('pointerup', endDrag);
    window.removeEventListener('pointercancel', endDrag);
    restoreAria();
    host.remove();
  };
  window.addEventListener('pagehide', dispose);
  $('[data-action="settings"]').setAttribute('aria-expanded', 'false');
  $('[data-action="lyrics"]').setAttribute('aria-pressed', 'true');
  $('[data-action="collect"]').setAttribute('aria-haspopup', 'dialog');
  $('[data-action="collect"]').setAttribute('aria-expanded', 'false');
  ui.repeat.setAttribute('aria-haspopup', 'menu');
  ui.repeat.setAttribute('aria-expanded', 'false');
  applySettings();
  bindDialogSignals();
  dialogTreeObserver.observe(document.body, { childList: true, subtree: true });
  update();
})();
