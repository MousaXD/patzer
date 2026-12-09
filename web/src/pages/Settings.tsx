import StudyCalendarSettings from '../components/StudyCalendarSettings';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router-dom';
import { LANGUAGES, type Language } from '../lib/languages';
import { Volume2, VolumeX, Save, User as UserIcon, Palette, Sparkles, Type, Check, Smile } from 'lucide-react';
import { api } from '../api';
import { useAuth, type Profile, type BoardTheme, type SiteTheme } from '../state/auth';
import { getVoices, onVoicesReady, speak } from '../lib/tts';
import { getAudioLoadState, getAudioTheme, getAudioVolume, previewAudio, setAudioTheme, setAudioVolume, setSoundEnabled } from '../lib/sounds';
import { isAudioThemeExplicit, type AudioTheme } from '../lib/audioPreferences';

const EMOJIS = ['♟','♞','♝','♜','♛','♚','🦊','🐯','🦁','🐻','🐼','🐰','🐶','🐱','🐹','🐢','🐧','🐳','⭐','🌟'];

export default function Settings() {
  const { t, i18n } = useTranslation();
  const { user, setUser,sessionEpoch } = useAuth();
  const editRevision = useRef(0);
  const stayButtonRef = useRef<HTMLButtonElement>(null);
  const leaveDialogRef = useRef<HTMLDivElement>(null);
  // A save started under one account must never update the next account's
  // error, saving state or language after sign-out / account switching.
  const accountRevision = useRef(0);
  const previousIdentity = useRef<string | null>(null);
  const [form, setForm] = useState<Profile | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirtyState] = useState(false);
  // React Router installs its blocker in a passive effect. Keep one stable
  // predicate and update the authoritative dirty bit at the edit/save boundary,
  // not after the next render's effect, so Saved cannot leave a stale blocker.
  const dirtyRef = useRef(false);
  const setDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirtyState(value);
  }, []);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [audioTheme, setTheme] = useState<AudioTheme>(() => getAudioTheme());
  const [volume, setVolume] = useState(() => getAudioVolume());
  const [audioWarning, setAudioWarning] = useState(false);
  const shouldBlock = useCallback<Exclude<Parameters<typeof useBlocker>[0], boolean>>(
    ({ currentLocation, nextLocation }) =>
      dirtyRef.current && (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search || currentLocation.hash !== nextLocation.hash),
    [],
  );
  const blocker = useBlocker(shouldBlock);

  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    stayButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        blocker.reset();
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(leaveDialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (first && last && event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (first && last && !event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [blocker]);

  useEffect(() => {
    if (!user) {
      if (previousIdentity.current !== null) accountRevision.current += 1;
      previousIdentity.current = null;
      setForm(null);
      setDirty(false);
      setSaving(false);
      setSaved(false);
      setSaveError(null);
      return;
    }
    const nextIdentity=JSON.stringify([user.id,user.created_at,sessionEpoch]);
    const accountChanged = previousIdentity.current !== nextIdentity;
    previousIdentity.current = nextIdentity;
    // Other parts of the app can refresh the profile while this form is being
    // edited. Never replace an unsaved draft for the same signed-in account.
    if (!accountChanged && dirty) return;
    if (accountChanged) {
      accountRevision.current += 1;
      editRevision.current = 0;
      setDirty(false);
      setSaving(false);
      setSaved(false);
      setSaveError(null);
    }
    setForm({ ...user.profile });
    setTheme(isAudioThemeExplicit() ? getAudioTheme()
      : user.profile.move_sound_set === 'board'
        ? (user.profile.sound_set === 'soft' ? 'board-soft' : 'board')
        : (user.profile.sound_set === 'soft' ? 'soft' : 'natural'));
    setVolume(getAudioVolume());
  }, [user,sessionEpoch]);
  useEffect(() => onVoicesReady(() => setVoices(getVoices())), []);
  useEffect(() => {
    if (!dirty) return;
    const preventLoss = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', preventLoss);
    return () => window.removeEventListener('beforeunload', preventLoss);
  }, [dirty]);

  if (!form) return null;

  function set<K extends keyof Profile>(k: K, v: Profile[K]) {
    editRevision.current += 1;
    setForm((f) => f ? { ...f, [k]: v } : f);
    setSaved(false); setDirty(true); setSaveError(null);
  }

  async function save() {
    if (!form || saving || !dirty || !user) return;
    const submitted = form;
    const submittedRevision = editRevision.current;
    const submittedUserId = user.id;
    const submittedIncarnation = user.created_at;
    const submittedSessionEpoch = sessionEpoch;
    const submittedAccountRevision = accountRevision.current;
    const stillSubmittedAccount=()=>{
      const state=useAuth.getState();
      return accountRevision.current===submittedAccountRevision&&state.sessionEpoch===submittedSessionEpoch&&
        state.user?.id===submittedUserId&&state.user.created_at===submittedIncarnation;
    };
    setSaving(true);
    setSaveError(null);
    try {
      const { profile } = await api.patch<{ profile: Profile }>('/api/settings/profile', {
        display_name: submitted.display_name,
        avatar_emoji: submitted.avatar_emoji,
        language: submitted.language,
        audience: submitted.audience,
        chesscom_username: submitted.chesscom_username || null,
        lichess_username: submitted.lichess_username || null,
        coach_behavior: submitted.coach_behavior,
        tts_enabled: !!submitted.tts_enabled,
        tts_voice: submitted.tts_voice,
        tts_rate: submitted.tts_rate,
        tts_pitch: submitted.tts_pitch,
        board_theme: submitted.board_theme,
        piece_set: submitted.piece_set,
        site_theme: submitted.site_theme,
        sound_enabled: !!submitted.sound_enabled,
        sound_set: submitted.sound_set,
        move_sound_set: submitted.move_sound_set,
        blunder_warning: !!submitted.blunder_warning,
        kid_piece_emotions: !!submitted.kid_piece_emotions,
      });
      // PATCH returns the persisted profile. Updating auth locally avoids a
      // second GET that could fail or overwrite a newer unsaved edit.
      const currentUser = useAuth.getState().user;
      if (!stillSubmittedAccount()||currentUser?.id!==submittedUserId||profile.user_id!==submittedUserId) return;
      setUser({ ...currentUser, profile });
      if (editRevision.current === submittedRevision) {
        setForm({ ...profile });
        setDirty(false);
        setSaved(true);
        window.setTimeout(() => {
          // A previous save's acknowledgement must not clear a newer save's
          // message, especially after a user switch or an intervening edit.
          if (stillSubmittedAccount()&&editRevision.current===submittedRevision) setSaved(false);
        }, 1800);
      }
      // Language application is separate from persistence. A browser/i18n
      // failure must not falsely report that the server rejected the save.
      void i18n.changeLanguage(profile.language).catch(() => undefined);
    } catch {
      // A rejected PATCH keeps the unsaved draft and retry action available.
      if (stillSubmittedAccount()) {
        setSaveError(t('settings.saveFailed', { defaultValue: 'Unable to save settings. Check your connection and try again.' }));
      }
    } finally {
      if (stillSubmittedAccount()) setSaving(false);
    }
  }

  const langVoices = voices.filter((v) => v.lang.toLowerCase().startsWith(form.language));

  const themeChoices: { id: AudioTheme; label: string; detail: string }[] = [
    { id: 'natural', label: 'Natural (default)', detail: 'Short, dry chess-piece clicks for every game event.' },
    { id: 'board', label: 'Board (legacy)', detail: 'Recorded moves with original classic alerts.' },
    { id: 'board-soft', label: 'Board + Soft (legacy)', detail: 'Recorded moves with the original softer check and game-end alerts.' },
    { id: 'classic', label: 'Classic (legacy)', detail: 'Original synthesized knocks and bell alerts.' },
    { id: 'soft', label: 'Soft (legacy)', detail: 'Original knocks with softer alerts.' },
  ];

  function chooseAudioTheme(theme: AudioTheme) {
    setTheme(theme);
    setAudioTheme(theme);
    // Natural maps to the legacy Classic defaults so other devices also
    // discover Natural unless the user explicitly selected Board or Soft.
    set('move_sound_set', theme === 'board' || theme === 'board-soft' ? 'board' : 'classic');
    set('sound_set', theme === 'soft' || theme === 'board-soft' ? 'soft' : 'classic');
    setAudioWarning(false);
  }

  async function listen(theme: AudioTheme, kind: 'move' | 'capture' | 'check') {
    const ok = await previewAudio(theme, kind);
    setAudioWarning(!ok && (theme === 'natural' || theme === 'board' || theme === 'board-soft') && getAudioLoadState() === 'failed');
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 pb-24">
      {blocker.state === 'blocked' && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4">
          <div ref={leaveDialogRef} role="alertdialog" aria-modal="true" aria-labelledby="settings-leave-title" aria-describedby="settings-leave-description"
            className="w-full max-w-md rounded-2xl border border-ink-200 bg-white p-6 text-ink-900 shadow-2xl dark:border-ink-700 dark:bg-ink-800 dark:text-cream">
            <h2 id="settings-leave-title" className="text-lg font-semibold">
              {t('settings.leaveTitle', { defaultValue: 'Leave without saving?' })}
            </h2>
            <p id="settings-leave-description" className="mt-2 text-sm text-ink-500 dark:text-ink-300">
              {t('settings.leaveDescription', { defaultValue: 'You have unsaved profile changes. Leaving this page will discard your draft.' })}
            </p>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <button ref={stayButtonRef} type="button" className="btn-secondary" onClick={() => blocker.reset()}>
                {t('settings.keepEditing', { defaultValue: 'Keep editing' })}
              </button>
              <button type="button" className="btn-primary" onClick={() => blocker.proceed()}>
                {t('settings.discardChanges', { defaultValue: 'Discard changes' })}
              </button>
            </div>
          </div>
        </div>
      )}
      <header>
        <h1 className="page-h1">{t('settings.title')}</h1>
        <p className="page-sub">{t('settings.subtitle')}</p>
      </header>

      {user?.role === 'admin' && (
        <div className="flex items-start gap-3 rounded-xl border border-accent-500/30 bg-accent-50/70 px-4 py-3 text-sm text-accent-700 dark:bg-accent-700/10 dark:text-accent-300">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0" />
          <div>{t('settings.adminHint')}</div>
        </div>
      )}

      {/* Profile */}
      {user&&<StudyCalendarSettings key={JSON.stringify([user.id,user.created_at])} owner={user.id}/>}
      <section className="card overflow-hidden">
        <div className="section-header">
          <div className="section-icon bg-accent-500/15 text-accent-600"><UserIcon className="h-4 w-4" /></div>
          <div>
            <div className="section-title">{t('settings.profile')}</div>
            <div className="section-desc">{t('settings.profileDesc')}</div>
          </div>
        </div>
        <div className="grid gap-4 p-5 sm:grid-cols-2">
          <div className="sm:col-span-2 flex items-center gap-4">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-ink-100 text-3xl dark:bg-ink-700">
              {form.avatar_emoji}
            </div>
            <div className="flex-1">
              <label htmlFor="settings-display-name" className="label mb-1 block">{t('settings.displayName')}</label>
              <input id="settings-display-name" className="input" value={form.display_name} onChange={(e) => set('display_name', e.target.value)} />
            </div>
          </div>
          <div className="sm:col-span-2">
            <label className="label mb-1 block">{t('settings.avatar')}</label>
            <div className="flex flex-wrap gap-1">
              {EMOJIS.map((emoji) => (
                <button key={emoji} type="button" onClick={() => set('avatar_emoji', emoji)} aria-pressed={form.avatar_emoji === emoji} aria-label={`Avatar ${emoji}`}
                  className={`flex h-10 w-10 items-center justify-center rounded-lg text-xl transition-colors
                    ${form.avatar_emoji === emoji ? 'bg-ink-900 text-cream ring-2 ring-accent-500/30 dark:bg-cream dark:text-ink-900' : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}>
                  {emoji}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label htmlFor="settings-language" className="label mb-1 block">{t('settings.language')}</label>
            <select id="settings-language" className="input" value={form.language} onChange={(e) => set('language', e.target.value as Language)}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.native}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="settings-audience" className="label mb-1 block">{t('settings.audience')}</label>
            <select id="settings-audience" className="input" value={form.audience} onChange={(e) => set('audience', e.target.value as Profile['audience'])}>
              <option value="kid">{t('settings.audienceLevel.kid')}</option>
              <option value="beginner">{t('settings.audienceLevel.beginner')}</option>
              <option value="intermediate">{t('settings.audienceLevel.intermediate')}</option>
              <option value="advanced">{t('settings.audienceLevel.advanced')}</option>
            </select>
            <div className="mt-1 text-xs text-ink-400">{t('settings.audienceHelp')}</div>
          </div>
          <div>
            <label htmlFor="settings-chesscom" className="label mb-1 block">{t('settings.chessCom')}</label>
            <input id="settings-chesscom" className="input" value={form.chesscom_username ?? ''} onChange={(e) => set('chesscom_username', e.target.value)} placeholder="username" />
            <div className="mt-1 text-xs text-ink-400">{t('settings.chessComHelp')}</div>
          </div>
          <div>
            <label htmlFor="settings-lichess" className="label mb-1 block">{t('settings.lichess')}</label>
            <input id="settings-lichess" className="input" value={form.lichess_username ?? ''} onChange={(e) => set('lichess_username', e.target.value)} placeholder="username" />
            <div className="mt-1 text-xs text-ink-400">{t('settings.lichessHelp')}</div>
          </div>
        </div>
      </section>

      {/* Appearance */}
      <section className="card overflow-hidden">
        <div className="section-header">
          <div className="section-icon bg-purple-500/15 text-purple-600"><Palette className="h-4 w-4" /></div>
          <div>
            <div className="section-title">{t('settings.appearance')}</div>
            <div className="section-desc">{t('settings.appearanceDesc')}</div>
          </div>
        </div>
        <div className="space-y-6 p-5">
          <div>
            <label className="label mb-2 block">{t('settings.siteTheme')}</label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(['light','dark','auto'] as SiteTheme[]).map((th) => (
                <SiteThemeOption key={th} value={th} selected={form.site_theme === th} onPick={() => set('site_theme', th)} label={t(`settings.siteTheme${th[0]!.toUpperCase()}${th.slice(1)}`)} />
              ))}
            </div>
          </div>
          <div>
            <label className="label mb-2 block">{t('settings.boardTheme')}</label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(['wood','green','blue'] as BoardTheme[]).map((th) => (
                <BoardThemeOption key={th} value={th} selected={form.board_theme === th} onPick={() => set('board_theme', th)} label={t(`settings.board${th[0]!.toUpperCase()}${th.slice(1)}`)} />
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Coach */}
      <section className="card overflow-hidden">
        <div className="section-header">
          <div className="section-icon bg-emerald-500/15 text-emerald-600"><Sparkles className="h-4 w-4" /></div>
          <div>
            <div className="section-title">{t('coach.title')}</div>
            <div className="section-desc">{t('settings.coachDesc')}</div>
          </div>
        </div>
        <div className="space-y-3 p-5">
          <div id="settings-coach-behavior-label" className="label mb-1">{t('settings.coachBehavior')}</div>
          <div role="group" aria-labelledby="settings-coach-behavior-label" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(['silent','on_demand','always_on_pedagogical'] as const).map((b) => (
              <button key={b} type="button" aria-pressed={form.coach_behavior===b} onClick={() => set('coach_behavior', b)}
                className={`min-h-11 rounded-xl border p-3 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-board-dark focus-visible:ring-offset-2 dark:focus-visible:ring-offset-chesscom-900
                  ${form.coach_behavior === b
                    ? 'border-ink-900 bg-ink-900 text-cream dark:border-cream dark:bg-cream dark:text-ink-900'
                    : 'border-ink-200 bg-white hover:border-ink-300 dark:border-ink-700 dark:bg-ink-800 dark:hover:border-ink-600'}`}>
                <div className="font-medium">{t(`coach.behavior.${b}`)}</div>
                <div className={`mt-1 text-xs ${form.coach_behavior === b ? 'opacity-80' : 'text-ink-500'}`}>
                  {t(`settings.behaviorDesc.${b}`)}
                </div>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Sound + warnings */}
      <section className="card overflow-hidden">
        <div className="section-header">
          <div className="section-icon bg-blue-500/15 text-blue-600"><Sparkles className="h-4 w-4" /></div>
          <div>
            <div className="section-title">{t('settings.soundAssist')}</div>
            <div className="section-desc">{t('settings.soundAssistDesc')}</div>
          </div>
        </div>
        <div className="space-y-3 p-5">
          <label className="flex cursor-pointer items-start gap-3 rounded-lg p-2 hover:bg-ink-50 dark:hover:bg-ink-700/50">
            <input type="checkbox" className="mt-1" checked={!!form.sound_enabled}
              onChange={(e) => { set('sound_enabled', e.target.checked ? 1 : 0); setSoundEnabled(e.target.checked); }} />
            <div className="flex items-center gap-2">
              {!!form.sound_enabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              <div>
                <div className="text-sm font-medium">{t('settings.soundEffects')}</div>
                <div className="text-xs text-ink-500">{t('settings.soundEffectsDesc')}</div>
              </div>
            </div>
          </label>
          {!!form.sound_enabled && (
            <div className="space-y-4 pl-8">
              <div>
                <label htmlFor="chess-sound-volume" className="label mb-2 block">Chess sound volume: {Math.round(volume * 100)}%</label>
                <input id="chess-sound-volume" type="range" min="0" max="100" step="5" value={Math.round(volume * 100)}
                  onChange={(e) => { const next = Number(e.target.value) / 100; setVolume(next); setAudioVolume(next); }}
                  className="h-2 w-full cursor-pointer appearance-none rounded-full bg-ink-200 outline-none focus-visible:ring-2 focus-visible:ring-ink-500 dark:bg-ink-700 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-ink-900 dark:[&::-webkit-slider-thumb]:bg-cream [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-ink-900 dark:[&::-moz-range-thumb]:bg-cream" aria-label="Chess sound volume" />
                <div className="mt-1 text-xs text-ink-500">Theme and volume are saved on this device. Use Save to sync supported sound settings to your account.</div>
              </div>
              <div>
                <div className="label mb-2">Chess sound theme</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {themeChoices.map((choice) => (
                    <div key={choice.id} className={`flex items-center gap-2 rounded-xl border p-3 transition-colors ${audioTheme === choice.id
                      ? 'border-ink-900 bg-ink-900 text-white dark:border-cream dark:bg-cream dark:text-ink-900'
                      : 'border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-800'}`}>
                      <button type="button" className="min-w-0 flex-1 text-left"
                        onClick={() => chooseAudioTheme(choice.id)} aria-pressed={audioTheme === choice.id}>
                        <span className="block text-sm font-medium">{choice.label}</span>
                        <span className="mt-1 block text-xs opacity-75">{choice.detail}</span>
                      </button>
                      <button type="button" className="rounded-md p-2 hover:bg-black/10 dark:hover:bg-white/10"
                        onClick={() => void listen(choice.id, choice.id === 'soft' || choice.id === 'classic' ? 'check' : 'move')}
                        title={`Preview ${choice.label}`} aria-label={`Preview ${choice.label}`}>
                        <Volume2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="mt-2 flex gap-2 text-xs">
                  <button type="button" className="btn-ghost px-2 py-1" onClick={() => void listen(audioTheme, 'capture')}>Preview capture</button>
                  <button type="button" className="btn-ghost px-2 py-1" onClick={() => void listen(audioTheme, 'check')}>Preview check</button>
                </div>
                {audioWarning && <p role="status" className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                  The bundled chess recordings could not be loaded. Natural audio stays silent instead of playing synthesized fallback sounds.
                </p>}
              </div>
            </div>
          )}
          <label className="flex cursor-pointer items-start gap-3 rounded-lg p-2 hover:bg-ink-50 dark:hover:bg-ink-700/50">
            <input type="checkbox" className="mt-1" checked={!!form.blunder_warning} onChange={(e) => set('blunder_warning', e.target.checked ? 1 : 0)} />
            <div>
              <div className="text-sm font-medium">{t('settings.blunderWarning')}</div>
              <div className="text-xs text-ink-500">{t('settings.blunderWarningDesc')}</div>
            </div>
          </label>
        </div>
      </section>

      {/* Living pieces — only for the kid audience. The toggle is gated on
          `audience === 'kid'` so older players don't see a feature meant for
          7-10 year olds. The previews are static SVGs of the actual moods. */}
      {form.audience === 'kid' && (
        <section className="card overflow-hidden">
          <div className="section-header">
            <div className="section-icon bg-pink-500/15 text-pink-600"><Smile className="h-4 w-4" /></div>
            <div>
              <div className="section-title">{t('settings.kidEmotions')}</div>
              <div className="section-desc">{t('settings.kidEmotionsDesc')}</div>
            </div>
          </div>
          <div className="space-y-4 p-5">
            <label className="flex cursor-pointer items-start gap-3 rounded-lg p-2 hover:bg-ink-50 dark:hover:bg-ink-700/50">
              <input
                type="checkbox"
                className="mt-1"
                checked={!!form.kid_piece_emotions}
                onChange={(e) => set('kid_piece_emotions', e.target.checked ? 1 : 0)}
              />
              <div>
                <div className="text-sm font-medium">{t('settings.kidEmotionsEnable')}</div>
                <div className="text-xs text-ink-500">{t('settings.kidEmotionsEnableHelp')}</div>
              </div>
            </label>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MoodPreview moodClass="mood-hero"     glyph="🦸" title={t('settings.mood.hero')}     desc={t('settings.mood.heroDesc')} />
              <MoodPreview moodClass="mood-stressed" glyph="😱" title={t('settings.mood.stressed')} desc={t('settings.mood.stressedDesc')} />
              <MoodPreview moodClass="mood-guarding" glyph="🛡️" title={t('settings.mood.guarding')} desc={t('settings.mood.guardingDesc')} />
              <MoodPreview moodClass="mood-sleeping" glyph="💤" title={t('settings.mood.sleeping')} desc={t('settings.mood.sleepingDesc')} />
            </div>
          </div>
        </section>
      )}

      {/* Voice */}
      <section className="card overflow-hidden">
        <div className="section-header">
          <div className="section-icon bg-amber-500/15 text-amber-600"><Type className="h-4 w-4" /></div>
          <div>
            <div className="section-title">{t('settings.tts')}</div>
            <div className="section-desc">{t('settings.ttsDesc')}</div>
          </div>
        </div>
        <div className="space-y-4 p-5">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={!!form.tts_enabled} onChange={(e) => set('tts_enabled', e.target.checked ? 1 : 0)} />
            <span className="text-sm">{t('settings.ttsEnable')}</span>
          </label>
          {!!form.tts_enabled && (
            <>
              <div>
                <label htmlFor="settings-tts-voice" className="label mb-1 block">{t('settings.ttsVoice')}</label>
                <select id="settings-tts-voice" className="input" value={form.tts_voice ?? ''} onChange={(e) => set('tts_voice', e.target.value || null)}>
                  <option value="">{t('settings.ttsVoiceNone')}</option>
                  {langVoices.map((v) => (
                    <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang})</option>
                  ))}
                </select>
                {langVoices.length === 0 && (
                  <p className="mt-1 text-xs text-ink-400">{t('settings.ttsNoVoices')}</p>
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="settings-tts-rate" className="label mb-1 block">{t('settings.ttsRate')}: <span className="font-mono text-ink-700 dark:text-ink-200">{form.tts_rate.toFixed(2)}</span></label>
                  <input id="settings-tts-rate" type="range" min={0.5} max={2} step={0.05} value={form.tts_rate} onChange={(e) => set('tts_rate', Number(e.target.value))} className="w-full" />
                </div>
                <div>
                  <label htmlFor="settings-tts-pitch" className="label mb-1 block">{t('settings.ttsPitch')}: <span className="font-mono text-ink-700 dark:text-ink-200">{form.tts_pitch.toFixed(2)}</span></label>
                  <input id="settings-tts-pitch" type="range" min={0} max={2} step={0.05} value={form.tts_pitch} onChange={(e) => set('tts_pitch', Number(e.target.value))} className="w-full" />
                </div>
              </div>
              <button onClick={() => {
                const text = i18n.getFixedT(form.language)('settings.ttsPreviewText');
                speak(text, { voice: form.tts_voice, rate: form.tts_rate, pitch: form.tts_pitch, lang: form.language });
              }} className="btn-secondary self-start text-sm">
                <Volume2 className="h-4 w-4" /> {t('settings.ttsPreview')}
              </button>
            </>
          )}
        </div>
      </section>

      {/* Sticky save bar — uses position:sticky inside the form column so the
          mobile soft keyboard pushes the page (and the bar) up naturally rather
          than the bar floating over the focused input. The aria-live region
          announces "Saved" to screen readers without stealing focus. */}
      <div className="sticky bottom-0 -mx-4 mt-4 border-t border-ink-200 bg-cream/95 px-4 py-3 backdrop-blur sm:-mx-0 sm:rounded-b-2xl dark:border-ink-700 dark:bg-ink-900/95"
           style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
        <div className="mx-auto flex max-w-3xl items-center justify-between">
          <div className="min-w-0 pr-3 text-sm text-ink-500" aria-live="polite" aria-atomic="true">
            {saveError ? <span role="alert" className="text-bad">{saveError}</span>
              : saving ? t('settings.saving', { defaultValue: 'Saving settings…' })
              : saved ? <span className="inline-flex items-center gap-1 text-accent-600"><Check className="h-4 w-4" />{t('settings.saved')}</span>
              : dirty ? t('settings.unsaved') : t('settings.noChanges')}
          </div>
          <button type="button" onClick={() => void save()} disabled={!dirty || saving} className="btn-primary min-h-11 shrink-0">
            <Save className="h-4 w-4" /> {saving ? t('settings.saving', { defaultValue: 'Saving…' }) : t('common.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

function MoodPreview({ moodClass, glyph, title, desc }: { moodClass: string; glyph: string; title: string; desc: string }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-ink-200 bg-white p-3 text-center dark:border-ink-700 dark:bg-ink-800">
      <div className={`relative mb-2 h-9 w-9 ${moodClass}`}>
        <span className="mood-glyph" style={{ fontSize: 18 }}>{glyph}</span>
      </div>
      <div className="text-sm font-semibold">{title}</div>
      <div className="mt-0.5 text-xs leading-snug text-ink-500">{desc}</div>
    </div>
  );
}

function SiteThemeOption({ value, selected, onPick, label }: { value: SiteTheme; selected: boolean; onPick: () => void; label: string }) {
  return (
    <button type="button" onClick={onPick} aria-pressed={selected}
      className={`group relative overflow-hidden rounded-xl border p-2 text-xs font-medium transition-all
        ${selected ? 'border-ink-900 ring-2 ring-accent-500/30 dark:border-cream' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700 dark:hover:border-ink-600'}`}>
      <div className="relative h-16 overflow-hidden rounded-lg">
        {value === 'light' && <div className="h-full w-full bg-gradient-to-br from-cream to-amber-50">
          <div className="absolute inset-x-2 top-2 h-1 rounded bg-ink-200" />
          <div className="absolute inset-x-2 top-4 h-1 w-12 rounded bg-ink-300" />
          <div className="absolute bottom-2 left-2 h-3 w-3 rounded-full bg-accent-500" />
        </div>}
        {value === 'dark' && <div className="h-full w-full bg-gradient-to-br from-ink-900 to-ink-800">
          <div className="absolute inset-x-2 top-2 h-1 rounded bg-ink-700" />
          <div className="absolute inset-x-2 top-4 h-1 w-12 rounded bg-ink-600" />
          <div className="absolute bottom-2 left-2 h-3 w-3 rounded-full bg-accent-500" />
        </div>}
        {value === 'auto' && <div className="grid h-full w-full grid-cols-2">
          <div className="bg-cream"><div className="m-2 h-1 w-8 rounded bg-ink-300" /></div>
          <div className="bg-ink-900"><div className="m-2 h-1 w-8 rounded bg-ink-600" /></div>
        </div>}
        {selected && (
          <div className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-accent-500 text-white shadow">
            <Check className="h-3 w-3" />
          </div>
        )}
      </div>
      <div className="mt-2">{label}</div>
    </button>
  );
}

function BoardThemeOption({ value, selected, onPick, label }: { value: BoardTheme; selected: boolean; onPick: () => void; label: string }) {
  const colors = {
    wood:  { l: '#f0d9b5', d: '#b58863' },
    green: { l: '#eeeed2', d: '#769656' },
    blue:  { l: '#dee3e6', d: '#788a94' },
  }[value];
  return (
    <button type="button" onClick={onPick} aria-pressed={selected}
      className={`group relative overflow-hidden rounded-xl border p-2 text-xs font-medium transition-all
        ${selected ? 'border-ink-900 ring-2 ring-accent-500/30 dark:border-cream' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700 dark:hover:border-ink-600'}`}>
      <div className="relative">
        <div className="grid aspect-square w-full grid-cols-8 grid-rows-8 overflow-hidden rounded-lg shadow-inner">
          {Array.from({ length: 64 }).map((_, i) => {
            const x = i % 8; const y = Math.floor(i / 8);
            const isDark = (x + y) % 2 === 1;
            return <div key={i} style={{ background: isDark ? colors.d : colors.l }} />;
          })}
        </div>
        {selected && (
          <div className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-accent-500 text-white shadow">
            <Check className="h-3 w-3" />
          </div>
        )}
      </div>
      <div className="mt-2">{label}</div>
    </button>
  );
}

