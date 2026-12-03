/**
 * Complete 5-language i18n loader & DOM translator for Digital Danjiki Dojo.
 * Default Japanese (ja) dictionary is bundled inline to match static HTML with
 * zero layout shift; en / zh / ko / vi are lazy-loaded on demand.
 */

export const SUPPORTED_LANGS = Object.freeze(['ja', 'en', 'zh', 'ko', 'vi']);

export const LANG_LOCALES = Object.freeze({
  ja: 'ja-JP',
  en: 'en-US',
  zh: 'zh-CN',
  ko: 'ko-KR',
  vi: 'vi-VN',
});

export const OG_LOCALES = Object.freeze({
  ja: 'ja_JP',
  en: 'en_US',
  zh: 'zh_CN',
  ko: 'ko_KR',
  vi: 'vi_VN',
});

const JA_DICT = {
  meta_title: 'デジタル断食道場 | Gemini Decision 1 6秒動画AI断食ガード',
  meta_desc: 'Gemini Decision 1 で6秒おきにカメラ映像から食事と在席を同時判定。無料枠 10K RPD / 50K TPM を最大限活かし、睡眠・離席時は自動で実行間隔を延長するモダン断食道場PWA。',
  skip_to_main: 'メインコンテンツへ移動',
  brand_name: 'デジタル断食道場',
  brand_sub: 'Digital Danjiki Dojo',
  nav_aria: 'メインナビゲーション',
  nav_guard: '断食ガード',
  nav_quota: '無料枠最適化',
  nav_log: '判定ログ',
  nav_guide: '仕組み・FAQ',
  lang_label: '表示言語',
  theme_label: 'テーマ切替',
  theme_light: 'ライト',
  theme_dark: 'ダーク',
  theme_system: '自動',
  btn_api_key: 'APIキー',
  btn_api_key_ready: 'APIキー設定済',
  btn_install_pwa: 'アプリをインストール',
  btn_dismiss_install: '閉じる',
  offline_banner: 'オフライン状態です。Gemini Decision 1 判定にはインターネット接続が必要です。',

  hero_title: '6秒ごとのAI見守りで、無意識の間食を断つ。',
  hero_lead: 'Gemini Decision 1 のゼロ出力トークン判定で、カメラの6秒動画から「食事」と「在席・睡眠」を同時に高精度判定。無料枠（1日10,000回・50K TPM）を賢く使い切ります。',

  setup_badge: 'STEP 1 · 初期設定',
  setup_title: 'Gemini Decision 1 の APIキーを入力して入道',
  setup_desc: 'Google AI Studio で取得した API キーを入力してください。映像とキーはブラウザから Google の Decisions API へ直接送信され、外部サーバーには一切保存されません。',
  setup_get_key: 'Google AI Studio で無料APIキーを取得 ↗',
  setup_input_label: 'Gemini API キー (x-goog-api-key)',
  setup_input_placeholder: 'AIzaSy...',
  setup_show_key: '表示切替',
  key_storage_aria: 'APIキーの保存方法',
  setup_persist_local: 'この端末に保存（次回から自動入力）',
  setup_persist_session: 'このタブを閉じるまでのみ保持（高セキュリティ）',
  setup_verify_btn: '接続テストして保存',
  setup_verifying: 'Gemini Decision 1 に接続確認中...',
  setup_delete_btn: 'キーを削除',
  setup_close_btn: '閉じる',
  setup_privacy_note: '※ Google AI Studio 無料枠では送信データが Google の製品改善に利用される場合があります。完全非学習が必要な場合は有料枠キーをご利用ください。',
  setup_verified_ok: '接続成功 ({ms}ms · {tokens} tok) — 断食道場へようこそ！',
  setup_error_empty: 'APIキーを入力してください。',
  setup_error_invalid: 'APIキーが無効です。Google AI Studio でキーを確認してください。',
  setup_error_network: 'APIへの接続に失敗しました。通信環境をご確認ください。',

  workspace_aria: '断食ガード作業エリア',
  camera_section_title: '道場カメラ · 6秒動画見守り',
  camera_video_aria: '断食見守り用カメラプレビュー',
  camera_placeholder_title: 'カメラ待機中',
  camera_placeholder_desc: '「断食ガードを開始」を押すとカメラを起動し、6秒ごとに動画で食事・在席を判定します。',
  camera_select_label: '使用するカメラ',
  camera_default: '標準カメラ',
  camera_numbered: 'カメラ {n}',
  camera_mirror: '左右反転',
  btn_start_guard: '断食ガードを開始',
  btn_stop_guard: 'ガードを停止',
  btn_wake_now: '今すぐ再チェック',
  btn_test_alert: '警告テスト',
  notif_granted: '通知ON',
  notif_denied: '通知ブロック中',
  notif_prompt: '通知を許可',

  status_idle: '待機中',
  status_recording: '6秒動画を撮影中...',
  status_recording_probe: '在席確認クリップ撮影中...',
  status_analyzing: 'Gemini Decision 1 判定中...',
  status_backoff: '離席・睡眠省電力モード (次回 {sec}秒後)',
  status_quiet_pause: 'おやすみ時間帯・休止中',
  status_throttled: 'レート制限保護のため待機中 ({sec}秒)',
  status_fasting: '断食順調',
  status_hydration: '水分補給OK',
  status_verifying: '食事の可能性を連続確認中 ({cur}/{req})',
  status_eating: '食事を検知！断食中ですよ！',
  status_away: '離席検知 · 間隔を自動延長中',
  status_sleeping: '睡眠/消灯を検知 · 省電力待機中',
  status_ambiguous: '口元の動きを確認中 (高精度モード)',

  alert_banner_title: '食事を検知しました！',
  alert_banner_title_demo: '【テスト警告】食事を検知しました！',
  alert_banner_body: '連続 {streak} 回の6秒動画で食事動作（確信度 {prob}%）を検出しました。いまは断食の時間です。',
  alert_banner_body_drink: '連続 {streak} 回で飲水動作（確信度 {prob}%）を検出しました（厳格断食モード）。',
  alert_banner_body_caloric: '連続 {streak} 回で甘い飲料・カロリー飲料（確信度 {prob}%）を検出しました。',
  alert_voice_text: '断食道場からの警告です。食事を検知しました。今は断食の時間です。手を止めましょう。',
  alert_notif_title: '【デジタル断食道場】食事を検知しました！',
  alert_notif_body: '6秒動画の連続判定で食事を検出（{prob}%）。深呼吸して水やお茶にしましょう。',
  alert_notif_body_drink: '厳格断食モードで飲水動作を検出（{prob}%）。',
  alert_notif_body_caloric: '甘い飲料・カロリー飲料を検出（{prob}%）。水やお茶にしましょう。',
  alert_btn_ack: '了解・断食を続ける',
  alert_btn_false_positive: '誤判定として取り消す',

  metrics_aria: '最新の Gemini Decision 1 判定スコア',
  metric_person: '在席確率',
  metric_eating: '食事確率',
  metric_intensity: '食事強度',
  metric_activity: '推定状態',
  metric_interval: '現在の判定間隔',
  metric_resolution: '映像ティア',
  metric_latency: '応答速度',
  act_awake_fasting: '在席・断食中',
  act_drinking_beverage: '水分補給',
  act_caloric_drink: 'カロリー飲料',
  act_eating_food: '食事中',
  act_no_person: '不在',
  act_sleeping_or_drowsy: '睡眠・消灯',
  res_high: '高精細 (High)',
  res_low: '省トークン (Low)',
  tier_max_keyframes: 'MAX (6s High+静止画×2·8問)',
  tier_high_keyframe: 'BOOST (6s High+静止画×1·8問)',
  tier_high_video: 'HIGH (6s高精細動画·8問)',
  tier_eco_video: 'ECO (6s省トークン動画)',
  tier_away_probe: 'PROBE (離席2s軽量確認)',
  unit_sec: '{n}秒',
  unit_tok: '{n} tok',

  timer_section_title: '断食タイマー',
  timer_protocol_label: '断食プロトコル',
  protocol_custom: 'カスタム',
  timer_custom_hours: '目標時間 (1〜72h)',
  timer_elapsed: '経過時間',
  timer_remaining: '残り {time}',
  timer_completed: '目標達成！',
  timer_violations: '食事検知',
  timer_start_btn: 'タイマー開始',
  timer_reset_btn: 'リセット',
  stage_0: '消化期 (0–4h)',
  stage_1: 'グリコーゲン消費期 (4–12h)',
  stage_2: '脂肪燃焼シフト期 (12–16h)',
  stage_3: 'オートファジー活性目安 (16h+)',
  stage_disclaimer: '※ 体調優先のセルフ管理目安であり、医療助言ではありません。',

  quota_section_title: 'Gemini Decision 1 無料枠マキシマイザー',
  quota_subtitle: '1日 10,000回 (RPD) · 毎分 50,000トークン (TPM) · 出力 0トークンを最大限に自動配分',
  quota_rpd_label: '本日の判定回数 (RPD / PT 0:00 リセット)',
  quota_tpm_label: '直近60秒トークン消費 (TPM)',
  quota_rpm_label: '直近60秒リクエスト数 (RPM)',
  rpd_bar_aria: '本日のリクエスト消費率',
  tpm_bar_aria: '直近60秒のトークン消費率',
  rpm_bar_aria: '直近60秒のリクエストレート',
  quota_remaining_hours: '残り枠ペース: 推奨 {rec}秒間隔 · 本日見込 {proj}/10,000',
  quota_reset_in: 'PTリセットまで残り {h}時間{m}分',
  quota_saved_label: '離席・睡眠バックオフによる節約回数',
  quota_today_tokens: '本日の累計入力トークン (Text / Image / Audio)',
  quota_strategy_title: '50K TPM · 10K RPD 最大活用エンジン',
  quota_strategy_body: '在席時は「6秒高精細動画＋瞬間高精細キーフレーム2枚＋8項目精密判定（約4,760 tok/回 ≒ 47.6K TPM）」で 50K TPM 上限の最大約95%を活用し、小さな間食や咀嚼も高精度捕捉。TPM境界では自動で1枚→動画のみへ滑らかに切替え 429 を回避します。離席・睡眠時は2秒軽量プローブ＋段階延長（15s→120s）へ切替え、PT0:00リセットまでの残り時間に合わせて 10K RPD を無駄なく配分します。',

  settings_title: '見守り・無料枠・動画保存チューニング',
  setting_streak: '通知までの連続検知回数（誤判定防止）',
  setting_streak_1: '1回（即時・6秒）',
  setting_streak_2: '2回連続（推奨・12秒）',
  setting_streak_3: '3回連続（厳格・18秒）',
  setting_threshold: '食事判定しきい値',
  setting_resolution: '50K TPM / 10K RPD 活用モード',
  setting_res_max: '最大活用 MAX（推奨：6s動画＋高精細静止画2枚＋8項目 ≒ 47.6K TPM）',
  setting_res_auto: 'バランス（6s動画＋静止画1枚 ≒ 36.6K TPM）',
  setting_res_high: '標準 High 動画のみ（≒ 25.5K TPM）',
  setting_res_eco: '省トークン Eco（6s Low 動画 ≒ 13.5K TPM）',
  setting_surplus_turbo: '余剰 RPD ターボ（PTリセット前に日次枠が余る場合、自動で4秒間隔へ高速化）',
  setting_video_save: '送信動画のブラウザ保存 (IndexedDB)',
  video_save_all: 'すべての送信動画を保存（推奨・容量上限で自動ローテート）',
  video_save_incidents: '食事検知・要注意クリップのみ保存',
  video_save_meta: 'トークン数と判定結果のみ保存（動画は保存しない）',
  setting_video_cap: '動画アーカイブ容量上限',
  setting_max_backoff: '離席・睡眠時の最大間隔',
  backoff_60: '60秒',
  backoff_120: '120秒',
  backoff_180: '180秒',
  backoff_300: '300秒',
  setting_allow_liquids: '水・お茶・ブラックコーヒーの飲水を許可（甘い飲料は引き続き警告）',
  setting_motion_wake: '離席待機中に0トークン動体検知で即時復帰する',
  setting_rpd_conserve: 'PTリセットまでの残り時間に応じて 10K RPD ペースを自動調整',
  setting_sound: '道場の鐘・拍子木アラーム音',
  setting_voice: '音声読み上げ警告',
  setting_notif: 'OS/ブラウザ通知を送る',
  setting_quiet_hours: '就寝時間帯（おやすみ省電力）を指定する',
  setting_quiet_behavior_aria: '就寝時間帯の省電力動作',
  setting_quiet_start: '開始',
  setting_quiet_end: '終了',
  setting_quiet_backoff: '最大間隔で省電力巡回',
  setting_quiet_pause: 'API実行を完全休止',

  log_section_title: '判定ログ・保存動画アーカイブ & トークン履歴',
  tablist_aria: 'ログ表示切替タブ',
  log_tab_all: '判定タイムライン',
  log_tab_incidents: '食事検知履歴',
  log_tab_archive: '保存動画 & 日別トークン',
  archive_summary: '保存動画: {count}本 ({mb} MB / {cap} MB) · 全期間累計: {tokens} tok ({reqs}回)',
  archive_clear_videos: '動画のみ削除',
  log_clear: '履歴全削除',
  log_export: 'JSON出力',
  log_empty: 'まだ判定履歴がありません。カメラを起動して断食ガードを開始してください。',
  incidents_empty: '食事検知はありません。素晴らしい集中力です！',
  archive_empty: 'ブラウザに保存された動画・日別トークン履歴はまだありません。',
  archive_daily_title: '日別トークン消費履歴 (IndexedDB 永続保存 · PT基準)',
  archive_col_date: '日付 (PT)',
  archive_col_reqs: '判定回数',
  archive_col_tokens: '合計トークン',
  archive_col_breakdown: '内訳 (Text / Image / Audio)',
  archive_col_saved: '節約回数',
  btn_play_clip: '再生',
  btn_download_clip: '保存',
  btn_close_player: 'プレイヤーを閉じる',
  player_title: 'API送信クリップ再生 & トークン詳細',
  player_keyframes_label: '同時送信した高精細キーフレーム',
  player_no_video: 'この記録には動画データがありません（トークン・判定メタデータのみ保存）。',
  incident_streak: '連続 {n} 回',
  incident_revoked: '誤判定として取消済',
  incident_revoke_btn: '誤判定取消',

  guide_title: '仕組み・技術仕様・よくある質問 (FAQ)',
  spec_model: '使用モデル',
  spec_endpoint: 'APIエンドポイント',
  spec_cadence: '標準撮影・判定間隔',
  spec_cadence_val: '在席 6秒（余剰RPD時4秒可） / 離席・睡眠 15〜120秒自動延長',
  spec_quota: '対応無料枠',
  spec_output: '出力トークン消費',
  spec_output_val: '0 トークン（8項目較正済み確率出力）',
  spec_privacy: 'データ保存・処理方式',
  spec_privacy_val: '100% ブラウザ完結 (BYOK・動画とトークン履歴は端末 IndexedDB 保存)',

  faq_q1: 'なぜ通常のチャットAIではなく Gemini Decision 1 を使うのですか？',
  faq_a1: 'Gemini Decision 1 はテキスト生成を行わず（出力トークン常に0）、1本の6秒動画＋高精細キーフレームに対して「在席」「食事」「食べ物視認」「口元動作」「咀嚼」「カロリー飲料」「行動分類」「食事強度」の8質問を1回のフォワードパス（約0.4〜0.9秒）で同時評価し、較正された確率（0.01〜0.99）を返します。',
  faq_q2: '1日10,000回・50K TPMの無料枠をどう最大限活用していますか？',
  faq_a2: '在席6秒間隔（10回/分）では1回あたり最大5,000トークン使えるため、6秒高精細動画（1,584 tok）に高精細キーフレーム2枚（2,200 tok）と8項目精密判定（948 tok）を同時送信し約4,760 tok/回（≒ 47.6K TPM、上限の95%）を活用します。離席・睡眠時は2秒軽量プローブ＋段階延長で節約し、PT 0:00リセットまでの残り時間に合わせて10K RPDを配分します。',
  faq_q3: '送信した動画やトークン数はどこに保存されますか？',
  faq_a3: 'お使いのブラウザ内の IndexedDB に完全ローカル保存されます。タイムラインや「保存動画 & 日別トークン」タブから送信動画をいつでも再生・ダウンロードでき、設定した容量上限（既定 150 MB）を超えると古い通常クリップから自動削除されます。',
  faq_q4: '映像やAPIキーは外部のサーバーに保存されますか？',
  faq_a4: 'いいえ。本アプリは GitHub Pages 上の純粋な静的PWAです。APIキーと動画アーカイブはお使いの端末内にのみ保持され、Google の公式 Decisions API へ直接通信します。',

  err_camera_denied: 'カメラの使用が許可されませんでした。ブラウザのサイト設定からカメラを許可してください。',
  err_camera_unsupported: 'このブラウザまたは環境ではカメラ取得が利用できません（HTTPS接続が必要です）。',
  err_camera_disconnected: 'カメラ接続が切断されたためガードを停止しました。',
  err_rpd_exhausted: '本日の無料枠上限（10,000回）に近づいたため安全停止しました。米国太平洋時間 0:00 に自動リセットされます。',
  err_rate_limited: '一時的にレート制限（HTTP 429）に達しました。{sec}秒後に自動再開します。',
  err_safety_blocked: 'このクリップは安全フィルタによりスキップされました。次のサイクルを継続します。',
  err_api_generic: '一時的なAPI通信エラーが発生しました。自動で再試行します。',
  err_need_key_first: '先に Gemini Decision 1 の APIキーを入力して保存してください。',
  footer_note: 'デジタル断食道場 (Digital Danjiki Dojo) · Gemini Decision 1 50K TPM / 10K RPD Maximized PWA',
};

const loadedDicts = { ja: JA_DICT };

export async function loadLanguagePack(lang) {
  if (!SUPPORTED_LANGS.includes(lang)) return JA_DICT;
  if (loadedDicts[lang]) return loadedDicts[lang];
  const localeUrl = new URL(`./locales/${lang}.js`, import.meta.url).href;
  const mod = await import(localeUrl);
  loadedDicts[lang] = mod.default;
  return loadedDicts[lang];
}

export function getLoadedDictionary(lang) {
  return loadedDicts[lang] || JA_DICT;
}

/**
 * Matches static HTML ('ja') on cold visits to prevent post-paint CLS,
 * honoring explicit ?lang= query params or user-saved language preferences.
 */
export function detectInitialLang(savedLang = null) {
  try {
    const params = new URLSearchParams(globalThis.location?.search || '');
    const fromUrl = params.get('lang');
    if (fromUrl && SUPPORTED_LANGS.includes(fromUrl)) return fromUrl;
  } catch {
    // Ignore in non-browser environment
  }
  if (savedLang && SUPPORTED_LANGS.includes(savedLang)) return savedLang;
  return 'ja';
}

export function translate(lang, key, vars = null) {
  const dict = loadedDicts[lang] || JA_DICT;
  let str = dict[key] ?? JA_DICT[key] ?? key;
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v));
    }
  }
  return str;
}

export function applyDomTranslations(lang, root = document) {
  if (!root) return;
  if (root === document && document.documentElement) {
    document.documentElement.lang = lang;
    const title = translate(lang, 'meta_title');
    const desc = translate(lang, 'meta_desc');
    document.title = title;

    const descMeta = document.querySelector('meta[name="description"]');
    if (descMeta) descMeta.setAttribute('content', desc);

    const ogTitle = document.querySelector('meta[property="og:title"]');
    if (ogTitle) ogTitle.setAttribute('content', title);
    const ogDesc = document.querySelector('meta[property="og:description"]');
    if (ogDesc) ogDesc.setAttribute('content', desc);
    const ogLocale = document.querySelector('meta[property="og:locale"]');
    if (ogLocale) ogLocale.setAttribute('content', OG_LOCALES[lang] || 'ja_JP');
  }

  for (const el of root.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = translate(lang, key);
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.setAttribute('placeholder', translate(lang, key));
  }
  for (const el of root.querySelectorAll('[data-i18n-aria]')) {
    const key = el.getAttribute('data-i18n-aria');
    if (key) el.setAttribute('aria-label', translate(lang, key));
  }
}
