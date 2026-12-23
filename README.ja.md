<div align="center"><a href="README.md">English</a><span> · </span><a href="README.fr.md">Français</a><span> · </span><a href="README.de.md">Deutsch</a><span> · </span><a href="README.es.md">Español</a><span> · </span><a href="README.pt-BR.md">Português (Brasil)</a><span> · </span><a href="README.it.md">Italiano</a><span> · </span><strong>日本語</strong><span> · </span><a href="README.zh-CN.md">简体中文</a><span> · </span><a href="README.ar.md">العربية</a><span> · </span><a href="README.tr.md">Türkçe</a><span> · </span><a href="README.vi.md">Tiếng Việt</a><span> · </span><a href="README.ru.md">Русский</a><span> · </span><a href="README.uk.md">Українська</a></div>
<br />

<p align="center"><a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-banner-app-dark.webp"><img src="docs/assets/readme-banner-app-light.webp" width="880" alt="Yogurt。ボットを使わない AI 議事録アプリ。リリース計画の会議で「質問」を開いた画面。"></picture></a></p>

<div align="center"><strong>Yogurt</strong></div>
<div align="center">ボットが通話に参加しない、プライバシー重視の AI 議事録アプリ。<br />Granola、Otter、Fireflies に代わる、無料のオープンソースアプリです。</div>
<br />
<div align="center">
<a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt">ウェブサイト</a>
<span> · </span>
<a href="https://github.com/FrigadeHQ/yogurt">GitHub</a>
</div>

<div align="center"><sub><i><a href="README.md">英語版 README</a> からの翻訳です。内容に違いがある場合は、英語版が最新です。</i></sub></div>

## はじめに

Yogurt はマイクと通話の音声を録音し、お使いの Mac、Windows、Linux 上で文字起こしと要約を行います。Zoom、Teams、Meet の発言には話者名が付き、複数の会議をまたぐ質問にも出典付きで答えます。

## 開発の背景

会話の内容は、話した人たちだけのものであるべきです。きちんと議事録を残すのに、外部のサーバーやアカウントは必要ないはずです。そこで、録音から文字起こし、要約まで手元のパソコンで完結する Yogurt を作りました。インターネットには、モデルのダウンロードとアップデートの確認時、そして議事録の共有を選んだときに接続します。

## Yogurt の紹介

https://github.com/user-attachments/assets/0d5ea4bd-7c03-4f00-9da4-a591dcf5c482

## ダウンロード

Yogurt は [Mac](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-mac-arm64.dmg)、[Windows](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-windows-x64-setup.exe)、[Linux](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-linux-x86_64-setup.AppImage) で無料で使えます。

Mac では [Homebrew](https://brew.sh) からもインストールできます。

```sh
brew install --cask frigadehq/yogurt/yogurt
```

## 主な機能

- **リアルタイム文字起こし。** Yogurt が通話を録音し、話したそばから文字にします。
- **会議の要約。** 会話の内容と自分で書き加えたメモをまとめて、議事録を作成します。
- **標準でプライバシーを保護。** 音声と文字起こしはパソコン内に保存され、AI の処理もすべて手元で行われます。
- **無料でオープンソース。** アカウントを作らずに Yogurt を使えます。
- **誰が何を話したかを表示。** Mac、Windows、Linux で、Zoom、Teams、Meet の発言に話者名を付けます。
- **多言語対応。** ひとつの言語で話す会議なら、99 言語から選べます。「自動」では自分と通話相手の言葉をそれぞれの言語で文字にし、会議の途中で話す言語が変わっても切り替わります。
- **録音のリマインダー。** 対応アプリで通話が始まると、録音するかどうかを尋ねます。
- **出典付きの回答。** 複数の会議をまたぐ質問に答え、回答の根拠となった会議へのリンクを表示します。
- **フォルダと検索。** フォルダ、タイトル、メモ、文字起こしから会議を探せます。
- **コピーと書き出し。** 議事録や文字起こしをコピーでき、どちらも Markdown 形式で保存できます。
- **ローカル MCP サーバー。** 有効にすると、パソコン上のアプリから議事録、文字起こし、保存した音声、各会議のカレンダー情報（参加者の名前とメールアドレス）を読み取れます。
- **録音の自動停止。** 初期設定では、Yogurt が通話の終了を検知すると録音が止まります。「新規ノート」から自分で始めた録音は通話とは限らないため、停止する前に確認が入ります。

## デモを見る

https://github.com/user-attachments/assets/da16b894-beb1-491a-89e1-fd10666dc9b8

## 仕組み

1. **録音。** マイクと通話の音声を録音します。自分でメモも書き込めます。
2. **文字起こし。** Yogurt は whisper.cpp を使い、対応する Mac では Apple SpeechAnalyzer も使います。
3. **要約と質問。** llama.cpp を通じて、重みが公開されているモデルをパソコン上で実行します。

議事録を共有しない限り、会議データはパソコン内に保存され、Yogurt はモデルのダウンロードとアップデートの確認のためにインターネットに接続します。

<details><summary>会議データ、録音、設定、モデルの保存先</summary>

- Mac では `~/Library/Application Support/Yogurt` に保存します。
- Windows では `%APPDATA%\Yogurt` に保存します。
- Linux では `~/.config/Yogurt` に保存します。`$XDG_CONFIG_HOME` を設定している場合は `$XDG_CONFIG_HOME/Yogurt` に保存します。

</details>

## よくある質問

<details><summary><strong>どんなパソコンで使えますか？</strong></summary>

<br>

> Apple シリコン搭載の Mac（macOS 14.4 以降）、64 ビットの Windows PC（Windows 10 バージョン 2004 以降）、または 64 ビットの Linux PC（Ubuntu 22.04 以降）で使えます。いずれも 8 GB 以上のメモリが必要です。リアルタイムの文字起こしに処理が追いつかないパソコンでは、各会議の終了直後に文字起こしを行います。Windows と Linux では、非公開のカレンダーリンクを使ってカレンダーを連携します。

</details>

<details><summary><strong>Yogurt が会議に参加するのですか？</strong></summary>

<br>

> いいえ。Yogurt はマイクの音声とパソコンで再生される音を録音します。ボットは通話に参加しないので、録音することはほかの参加者に伝えてください。

</details>

<details><summary><strong>録音した音声は保存されますか？</strong></summary>

<br>

> 初期設定では保存されます。「設定」で音声の保存をオフにすると、それ以降の会議にはこの設定が適用されます。

</details>

<details><summary><strong>Yogurt は無料ですか？</strong></summary>

<br>

> はい。Yogurt は MIT ライセンスで公開されている無料のオープンソースアプリです。アカウントは不要です。

</details>

<details><summary><strong>Yogurt はオフラインでも使えますか？</strong></summary>

<br>

> はい。最初に一度 AI モデルをダウンロードすれば、文字起こしと要約はパソコン上で実行できます。

</details>

<details><summary><strong>会議の内容は AI の学習に使われますか？ Yogurt のスタッフが読むことはできますか？</strong></summary>

<br>

> いいえ。録音、文字起こし、議事録はパソコン内に保存され、AI モデルもパソコン上で動作するため、会議の内容を学習しません。Yogurt のスタッフが内容を読むことはできません。私たちに届く可能性があるのは、ご自身で作成することを選んだ共有リンクだけです。そのコピーはまずパソコン上で暗号化され、暗号鍵が私たちのサーバーに届くことはありません。Yogurt は、モデルのダウンロード、アップデートの確認、登録したカレンダーリンクからの予定の読み込み、そして Granola を連携した場合の Granola の議事録の取得のためにもインターネットに接続します。

</details>

<details><summary><strong>機密情報を扱う会議でも使えますか？</strong></summary>

<br>

> Yogurt は会議のデータをパソコン内に保存します。音声がアップロードされることはなく、文字起こしと要約もオフラインで行います。その会議の共有リンクを作成しない限り、会議のデータが私たちに届くことはありません。顧客との通話、カウンセリング、法律相談、取締役会など、音声をクラウドサービスに送れない場面に適しています。**設定**で音声の保存をオフにでき、ソースコードも公開されているので、誰でも動作を確認できます。録音する前に相手に知らせ、法律で求められる場合は同意を得てください。共有リンクは、患者の診療記録やその他の規制対象の情報を扱う用途には適していません。

</details>

<details><summary><strong>メモリはどれくらい必要ですか？</strong></summary>

<br>

> 8 GB 以上が必要です。セットアップ時にパソコンの性能を確認し、無理なく動かせる範囲で最適な文字起こしモデルと議事録作成モデルを選びます。メモリが 16 GB 以上あれば、多くの場合、より大きなモデルを使って質の高い議事録を作成できます。グラフィックスカードは不要です。ない場合はプロセッサーで動きます。

</details>

<details><summary><strong>録音済みの音声から議事録を作れますか？</strong></summary>

<br>

> はい。**ファイルをアップロード**から MP3、M4A、WAV 形式の録音を追加してください。会議をその場で録音したときと同じように、Yogurt がパソコン上で文字起こしを行い、議事録を作成します。

</details>

<details><summary><strong>すべての会議をまとめて質問の対象にできますか？</strong></summary>

<br>

> はい。**質問**では、ひとつの会議、フォルダ内の会議、またはすべての会議を対象に、「料金について何を決めた？」といった質問ができます。回答には根拠となった会議が示され、すべての処理はパソコン上で行われます。

</details>

<details><summary><strong>文字起こしの精度はクラウドサービスと比べてどうですか？</strong></summary>

<br>

> 英語とそのほかのヨーロッパの 24 言語には NVIDIA の Parakeet を、それ以外の言語には Whisper を使い、クラウドサービスに近い精度で文字起こしできます。Parakeet を動かすには処理が遅いパソコンでは、より小さな Whisper モデルを使うため、特に英語以外では誤りが増えます。名前や単語をカスタム辞書に登録すると、正しい表記で文字起こしできます。

</details>

<details><summary><strong>セットアップ時のダウンロード容量はどれくらいですか？</strong></summary>

<br>

> パソコンによって異なります。Yogurt はまず文字起こしの準備を整え、次にお使いのパソコンに合った議事録作成モデルをダウンロードします。セットアップが終わると録音できるようになり、議事録作成モデルのダウンロードが済めば、議事録の作成も質問もオフラインで使えます。

</details>

<details><summary><strong>AI アシスタントアプリと連携するには？</strong></summary>

<br>

> **設定 → AIアプリ**でアクセスを有効にし、ヘルパーコマンドをコピーして、アシスタントアプリにローカル MCP サーバーとして追加してください。初期設定ではアクセスは無効です。連携先のアプリは、会議（カレンダーの予定、参加者の名前とメールアドレスを含む）、議事録、文字起こしを読み取れますが、変更はできません。読み取った内容を、そのアプリが使うオンラインモデルに送信する場合があります。それ以降の読み取りを止めるには、Yogurt でアクセスを無効にしてください。

</details>

<details><summary><strong>ほかのアプリから MCP 経由で議事録を読めますか？</strong></summary>

<br>

> **設定 → AIアプリ**で有効にするまで、アクセスは無効です。アプリには、会議（カレンダーの予定、参加者の名前とメールアドレスを含む）、議事録、文字起こしへの読み取り専用アクセスが付与されます。Mac と Linux では、プロファイルフォルダ内に権限 `0600` のソケットを作成するため、自分のユーザーアカウントだけが開けます。Windows では起動するたびにランダムな名前の名前付きパイプを作成し、その名前はプロファイルフォルダにだけ保存します。アプリごとのトークンはないため、アクセスが有効な間は、自分のアカウントで動作するどのアプリからも読み取れます。「設定」には、接続中のアプリが自身で申告した名前が表示されます。

</details>

<details><summary><strong>Yogurt はどの AI モデルを使っていますか？</strong></summary>

<br>

> 文字起こしには、Parakeet TDT 0.6B v3（NVIDIA、CC BY 4.0）が対応する 25 言語では同モデルを、それ以外では Whisper を使い、どちらも whisper.cpp で実行します。Whisper はパソコンの性能に応じて large-v3-turbo またはより小さなモデルを使います。対応する Mac では Apple SpeechAnalyzer がリアルタイムの文字起こしを表示し、保存用の文字起こしは Parakeet または Whisper が作成します。会議後には、sherpa-onnx と ONNX Runtime を通じて TitaNet Large（NVIDIA、CC BY 4.0）を使い、通話相手側の話者を声で区別します。要約と回答には、Gemma 4、gpt-oss、Qwen3 の各シリーズから、重みが公開されているモデルをハードウェアに合わせて選び、llama.cpp でローカル実行します。アプリは Electron を使用し、アカウントは不要です。

</details>

<details><summary><strong>Yogurt はどの言語に対応していますか？</strong></summary>

<br>

> **話す言語**の初期設定は英語のみです。ほかの言語を使うには、**設定 → 録音とメモ → 言語**で、または録音前や録音中にノート下部の**英語**メニューで、**その他の言語**を選んでください。最初は言語を判別する**自動**が選ばれています。会議で使う言語がいつも同じなら、一覧の 99 言語からその言語を選べます。言語を指定すると自動判別を行わないため、言語を取り違えて別の言語で文字起こしされることはありません。
>
> 「自動」では、自分と通話相手がそれぞれの言語で話せます。会議の途中で誰かが別の言語に切り替えても、Yogurt がそれに合わせて文字起こしします。要約には会議で主に使われた言語か、**設定 → 要約の言語**で指定した言語を使います。「質問」の回答は質問と同じ言語で表示されます。「設定」ではアプリの表示言語も 32 言語から選べます。

</details>

<details><summary><strong>どの通話アプリで使えますか？</strong></summary>

<br>

> Yogurt はマイクとシステムの音声を録音するので、どのアプリの通話でも録音できます。通話の検知は Zoom、Teams、Meet に対応しています。Mac ではアクセシビリティの権限を許可すると、これらのアプリが表示する発言中の話者名も読み取れます。

</details>

<details><summary><strong>Yogurt は話者分離・話者認識（speaker diarization / speaker recognition）に対応していますか？</strong></summary>

<br>

> はい、対面の会議で使えます。1 本のマイクで部屋を録音すると、会議のあとに Yogurt が声で人を区別し（話者分離）、Speaker 1、Speaker 2 のようにラベルを付けます。通話では自分側と相手側がもともと別々に録音され、名前は Zoom、Teams、Meet から取得します。通話アプリが誰が話しているかを示さないときは、その行は「相手」と表示されます。すべてお使いのコンピューター上で約 100 MB の小さなモデルで動き、声は会議のあと保存されません。**話者を区別する** は **設定** でオン・オフできます。

</details>

<details><summary><strong>Yogurt は通話の開始をどうやって検知しますか？</strong></summary>

<br>

> どのアプリがマイクを使っているかを確認します。ブラウザでの通話では、タブのタイトルや、その時間帯に通話リンク付きのカレンダー予定があるかどうかも確認します。通話を検知すると録音するかどうかを尋ね、録音を選んだときだけ開始します。

</details>

<details><summary><strong>カレンダーを連携するには？</strong></summary>

<br>

> Mac では「設定」でカレンダーへのアクセスを許可してください。Yogurt がパソコンに登録済みのカレンダーを読み込み、その中から表示するものを選べます。Yogurt でカレンダーのアカウントにログインする必要はありません。

</details>

## サポート

- [ヘルプ](docs/README.md)
- [Discord](https://yogurt.so/discord)
- [不具合を報告](https://github.com/FrigadeHQ/yogurt/issues)

## 開発

- [ローカルでビルドして実行する](docs/building.md)
- [開発に参加する](CONTRIBUTING.md)

---

開発は [Frigade](https://frigade.com?utm_source=github&utm_medium=readme&utm_campaign=yogurt)、ライセンスは [MIT ライセンス](LICENSE)です。