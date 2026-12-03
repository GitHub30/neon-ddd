# デジタル断食道場 (Digital Danjiki Dojo)

**Gemini Decision 1 (`gemini-decision-1`)** を活用し、6秒ごとのカメラ動画から「食事動作」と「在席・睡眠」を同時に高精度判定するブラウザ完結型PWAです。

- **Live App (GitHub Pages)**: https://github30.github.io/neon-ddd/
- **LLMO Guide**: https://github30.github.io/neon-ddd/llms.txt

## 主な機能

- **6秒動画AI断食ガード**: `POST https://generativelanguage.googleapis.com/v1beta/decisions` へ6秒動画（`video/webm` / `video/mp4`、非対応環境はJPEGストーリーボードフォールバック）を送信し、`person_present` / `is_eating` / `activity_state` / `eating_intensity` の4質問をゼロ出力トークンで同時判定。
- **3層の誤判定防止**: 質問基準による除外・水分補給クラスの識別・連続検知ストライク（デフォルト2回連続＝12秒）により、飲水・会話・あくび・顔触れによる誤警告を抑制。
- **無料枠 10K RPD / 50K TPM 最大化**:
  - 在席時は高精細（`high`、約2,000 tok/回 ≒ 20K TPM）で咀嚼・間食を高精度検知し、直近60秒TPMに応じて自動で `low` へシフト。
  - 離席・睡眠を同時判定すると2秒軽量プローブ＋段階バックオフ（`15s → 30s → 60s → 120s`）へ移行し、起床16時間すべてを1日10,000回の無料枠に収めます。
  - 待機中は 0トークンのローカル動体検知で着席時に即復帰。
- **BYOK プライバシー設計**: 最初に Google AI Studio の API キーを入力して接続テスト。キーはブラウザ内（`localStorage` またはタブ限定 `sessionStorage`）のみに保持され、仲介サーバーなし。
- **モダンUI・多言語・PWA・完全最適化**:
  - 和紙ライトモード / 墨ダークモード / システム自動追従
  - 5言語ドロップダウン対応（日本語 / English / 中文 / 한국어 / Tiếng Việt）
  - PWAインストール・オフラインシェル・Web通知・道場の鐘サウンド（Web Audio API）
  - OGP / SEO / AIO / AEO / GEO / LLMO (`llms.txt`, `llms-full.txt`, JSON-LD `@graph`)

## ローカル実行 & テスト

```bash
# 自動ユニット・敵対的回帰テストを実行
node --test tests/*.test.mjs

# GitHub Pages 向け最適化静的ビルド (_site/) を生成
node scripts/build.mjs

# ローカル静的サーバーでプレビュー
npx serve _site
```
