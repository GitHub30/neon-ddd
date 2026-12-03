# デジタル断食道場 (Digital Danjiki Dojo)

**Gemini Decision 1 (`gemini-decision-1`)** を活用し、6秒ごとのカメラ動画＋高精細キーフレームから「食事動作」「カロリー飲料」「在席・睡眠」を同時に高精度判定し、送信動画とトークン履歴をブラウザ内に保存する純粋静的PWAです。

- **Live App (GitHub Pages)**: https://github30.github.io/neon-ddd/
- **LLMO Guide**: https://github30.github.io/neon-ddd/llms.txt

## 主な機能

- **50K TPM / 10K RPD 無料枠マキシマイザー**:
  - **MAX モード（既定）**: 6秒高精細動画（`1,584 image + 30 audio tok`）＋瞬間高精細キーフレーム2枚（`+2,200 image tok`）＋8項目精密判定（`~948 text tok`）＝ **約 4,762 tok/回（≒ 47.6K TPM / 50K上限の約95%）** を安全に使い切り、小さな間食や咀嚼を高精度捕捉。
  - **5段階自動ティア制御**: 直近60秒のスライディングTPMウィンドウ（リロード時も保持）を監視し、境界ティックでは `max_keyframes → high_keyframe → high_video → eco_video` へ自動シフトして HTTP 429 を回避。
  - **PT 0:00 基準 10K RPD ペース配分**: 米国太平洋時間リセットまでの残り時間から最適間隔を自動計算。離席・睡眠時は2秒軽量プローブ＋段階バックオフ（`15s → 30s → 60s → 120s`）＋0トークン動体検知で節約し、日次枠が余る場合はオプションの「余剰 RPD ターボ（4秒間隔）」にも対応。
- **送信動画 & トークン履歴のブラウザ保存 (IndexedDB)**:
  - API に送信した実際の動画クリップ（`.webm` / `.mp4`）と同時送信キーフレーム静止画、および `Text / Image / Audio` モダリティ別の累計トークン履歴をブラウザ内 IndexedDB（`danjiki_dojo_archive_v1`）に完全ローカル保存。
  - インライン動画プレイヤーでの再生・キーフレーム確認・単体ダウンロード・JSONエクスポート・容量上限（50/150/500 MB）による古い通常クリップ自動ローテートに対応。
- **8項目単一パス判定 & 誤判定防止**:
  - ゼロ出力トークン（`total_output_tokens = 0`）で `person_present` / `is_eating` / `food_visible` / `hand_to_mouth_food` / `chewing_motion` / `is_caloric_drink` / `activity_state` / `eating_intensity` を同時評価。
  - 水・お茶・ブラックコーヒーは許可しつつ甘い飲料（`caloric_drink`）は警告、さらに連続検知ストライク（既定2回＝12秒）で誤警告を防止。
- **BYOK プライバシー・モダンUI・多言語・PWA**:
  - Google AI Studio APIキーは端末内（`localStorage` またはタブ限定 `sessionStorage`）のみ保持。
  - 和紙ライトモード / 墨ダークモード / 5言語ドロップダウン（日本語 / English / 中文 / 한국어 / Tiếng Việt） / 厳格CSP / Lighthouse 100点最適化。

## ローカル実行 & テスト

```bash
# 自動ユニット・敵対的回帰テストを実行
node --test tests/*.test.mjs

# GitHub Pages 向け最適化静的ビルド (_site/) を生成
node scripts/build.mjs

# ローカル静的サーバーでプレビュー
npx serve _site
```
