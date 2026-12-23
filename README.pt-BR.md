<div align="center"><a href="README.md">English</a><span> · </span><a href="README.fr.md">Français</a><span> · </span><a href="README.de.md">Deutsch</a><span> · </span><a href="README.es.md">Español</a><span> · </span><strong>Português (Brasil)</strong><span> · </span><a href="README.it.md">Italiano</a><span> · </span><a href="README.ja.md">日本語</a><span> · </span><a href="README.zh-CN.md">简体中文</a><span> · </span><a href="README.ar.md">العربية</a><span> · </span><a href="README.tr.md">Türkçe</a><span> · </span><a href="README.vi.md">Tiếng Việt</a><span> · </span><a href="README.ru.md">Русский</a><span> · </span><a href="README.uk.md">Українська</a></div>
<br />

<p align="center"><a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-banner-app-dark.webp"><img src="docs/assets/readme-banner-app-light.webp" width="880" alt="Yogurt. Notas de reunião com IA, sem bot. O app mostra uma reunião de planejamento de lançamento com o painel Perguntar aberto."></picture></a></p>

<div align="center"><strong>Yogurt</strong></div>
<div align="center">Notas de reunião privadas com IA, sem bot na chamada.<br />Uma alternativa gratuita e de código aberto ao Granola, ao Otter e ao Fireflies.</div>
<br />
<div align="center">
<a href="https://yogurt.so?utm_source=github&utm_medium=readme&utm_campaign=yogurt">Site</a>
<span> · </span>
<a href="https://github.com/FrigadeHQ/yogurt">GitHub</a>
</div>

<div align="center"><sub><i>Tradução do <a href="README.md">README em inglês</a>. Em caso de divergência, a versão em inglês é a mais atual.</i></sub></div>

## Introdução

O Yogurt grava o áudio do microfone e da chamada, depois transcreve e resume a conversa no seu Mac ou computador com Windows ou Linux. Ele identifica pelo nome quem fala no Zoom, no Teams e no Meet e responde a perguntas sobre várias reuniões, indicando as fontes.

## Por que criamos o Yogurt

Nossas conversas só dizem respeito a nós. Fazer boas anotações não deveria exigir servidores de terceiros nem uma conta. Por isso, criamos o Yogurt para gravar, transcrever e resumir as reuniões no seu computador. Ele acessa a internet para baixar modelos e verificar se há atualizações, e quando você escolhe compartilhar uma nota.

## Conheça o Yogurt

https://github.com/user-attachments/assets/0d5ea4bd-7c03-4f00-9da4-a591dcf5c482

## Download

O Yogurt é gratuito para [Mac](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-mac-arm64.dmg), [Windows](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-windows-x64-setup.exe) e [Linux](https://github.com/FrigadeHQ/yogurt/releases/latest/download/Yogurt-linux-x86_64-setup.AppImage).

No Mac, você também pode usar o [Homebrew](https://brew.sh).

```sh
brew install --cask frigadehq/yogurt/yogurt
```

## O que o Yogurt faz

- **Transcrição ao vivo.** O Yogurt grava a chamada e transforma a fala em texto enquanto você conversa.
- **Resumos de reuniões.** O Yogurt resume a conversa e as anotações que você acrescentar.
- **Privacidade por padrão.** O áudio, as transcrições e o processamento de IA ficam no seu computador.
- **Gratuito e de código aberto.** Você pode usar o Yogurt sem criar uma conta.
- **Quem disse o quê.** O Yogurt identifica pelo nome quem fala no Zoom, no Teams e no Meet, tanto no Mac quanto no Windows e no Linux.
- **Idiomas.** Para reuniões em um só idioma, escolha um dos 99 disponíveis ou use o modo Automático, que acompanha cada lado da chamada no idioma em que fala, mesmo quando alguém muda de idioma durante a reunião.
- **Lembretes de gravação.** O Yogurt oferece a opção de gravar quando detecta o início de uma chamada compatível.
- **Respostas com fontes.** O Yogurt responde a perguntas sobre várias reuniões e inclui links para as fontes.
- **Pastas e busca.** Você pode encontrar reuniões por pasta, título, notas ou transcrição.
- **Cópia e exportação.** Você pode copiar as notas ou a transcrição, ou salvar ambas em Markdown.
- **Servidor MCP local.** Ao ativar esse recurso, você permite que os apps no computador leiam suas notas, transcrições, áudios salvos e dados de cada reunião no calendário (nomes e e-mails dos participantes).
- **Fim automático da gravação.** Por padrão, o Yogurt para de gravar quando detecta que a chamada terminou. Se você iniciar a gravação por **Nova nota**, o Yogurt pede confirmação antes de parar, pois pode não ser uma chamada.

## Veja a demonstração

https://github.com/user-attachments/assets/da16b894-beb1-491a-89e1-fd10666dc9b8

## Como funciona

1. **Grave.** Inicie a gravação do microfone e do áudio da chamada e acrescente suas próprias notas se quiser.
2. **Transcreva.** O Yogurt usa o whisper.cpp e, nos Macs compatíveis, o Apple SpeechAnalyzer.
3. **Resuma e faça perguntas.** O llama.cpp executa localmente um modelo de pesos abertos.

Os dados das reuniões ficam no seu computador, a menos que você compartilhe uma nota, e o Yogurt acessa a internet para baixar modelos e verificar se há atualizações.

<details><summary>Onde ficam suas reuniões, gravações, configurações e modelos</summary>

- No Mac, ficam em `~/Library/Application Support/Yogurt`.
- No Windows, ficam em `%APPDATA%\Yogurt`.
- No Linux, ficam em `~/.config/Yogurt` ou em `$XDG_CONFIG_HOME/Yogurt` se a variável estiver definida.

</details>

## Perguntas frequentes

<details><summary><strong>De que tipo de computador preciso?</strong></summary>

<br>

> Um Mac com chip da Apple e macOS 14.4 ou posterior, um PC de 64 bits com Windows 10 (versão 2004) ou posterior, ou um computador Linux de 64 bits com Ubuntu 22.04 ou posterior. Em todos os casos, são necessários pelo menos 8 GB de memória. Se o computador for lento demais para transcrever ao vivo, o Yogurt faz a transcrição logo após o fim de cada reunião. No Windows e no Linux, você conecta seu calendário usando um link privado.

</details>

<details><summary><strong>O Yogurt entra nas minhas reuniões?</strong></summary>

<br>

> Não. O Yogurt grava o áudio do microfone e o som reproduzido pelo computador. Como nenhum bot entra na chamada, avise os outros participantes de que você está gravando.

</details>

<details><summary><strong>As gravações ficam salvas?</strong></summary>

<br>

> O áudio é salvo por padrão, e você pode desativar essa opção nas Configurações para as próximas reuniões.

</details>

<details><summary><strong>O Yogurt é gratuito?</strong></summary>

<br>

> Sim. O Yogurt é gratuito e tem código aberto sob a licença MIT. Você não precisa de uma conta.

</details>

<details><summary><strong>O Yogurt funciona offline?</strong></summary>

<br>

> Sim. Basta baixar os modelos de IA uma vez para que o Yogurt faça as transcrições e os resumos no seu computador.

</details>

<details><summary><strong>O Yogurt usa minhas reuniões para treinar IA? Alguém da equipe do Yogurt pode ler o conteúdo delas?</strong></summary>

<br>

> Não. Suas gravações, transcrições e notas ficam no seu computador, e os modelos de IA também rodam nele, sem aprender com as suas reuniões. Ninguém da equipe do Yogurt pode ler esse conteúdo. A única coisa que pode chegar até nós é um link de compartilhamento que você escolhe criar. Essa cópia é criptografada primeiro no seu computador, e a chave nunca chega ao nosso servidor. O Yogurt também acessa a internet para baixar os modelos, verificar se há atualizações, consultar seu calendário caso você adicione um link e buscar suas notas do Granola se você conectar o Granola.

</details>

<details><summary><strong>É seguro usar o Yogurt em reuniões confidenciais?</strong></summary>

<br>

> O Yogurt mantém suas reuniões no seu computador. O áudio nunca é enviado para servidores, e as transcrições e os resumos são feitos offline. Nada de uma reunião chega até nós, a menos que você crie um link de compartilhamento para ela. Isso permite usá-lo em chamadas com clientes, sessões de terapia, trabalhos jurídicos e reuniões de conselho em que o áudio não pode ser enviado a um serviço na nuvem. Você também pode desativar o salvamento do áudio nas **Configurações** e, como o Yogurt tem código aberto, qualquer pessoa pode verificar o que ele faz. Avise as pessoas antes de gravá-las e obtenha o consentimento delas quando a lei exigir. Links de compartilhamento não são adequados para prontuários de pacientes ou outras informações sujeitas a regulamentação.

</details>

<details><summary><strong>De quanta memória preciso?</strong></summary>

<br>

> Pelo menos 8 GB. Durante a configuração, o Yogurt verifica seu computador e escolhe os melhores modelos de transcrição e de geração de notas que ele consegue rodar bem. Com 16 GB ou mais, o Yogurt geralmente consegue rodar um modelo maior que produz notas de melhor qualidade. Você não precisa de placa de vídeo: sem ela, o Yogurt roda no processador.

</details>

<details><summary><strong>Posso transformar uma gravação que já tenho em notas?</strong></summary>

<br>

> Sim. Use **Carregar um arquivo** para adicionar uma gravação em MP3, M4A ou WAV. O Yogurt transcreve o áudio no seu computador e gera as notas, como faria em uma reunião ao vivo.

</details>

<details><summary><strong>Posso fazer perguntas sobre todas as minhas reuniões de uma vez?</strong></summary>

<br>

> Sim. Use **Perguntar** para fazer perguntas sobre uma reunião, uma pasta ou todas as reuniões de uma vez, como “O que decidimos sobre os preços?”. As respostas indicam quais reuniões serviram de fonte, e tudo roda no seu computador.

</details>

<details><summary><strong>Como a precisão se compara à da transcrição na nuvem?</strong></summary>

<br>

> O Yogurt usa o Parakeet da NVIDIA para o inglês e outros 24 idiomas europeus e o Whisper para os demais, com precisão próxima à da transcrição na nuvem. Computadores lentos demais para rodar o Parakeet usam um modelo menor do Whisper, que comete mais erros, principalmente em outros idiomas além do inglês. Você pode adicionar nomes e palavras a um vocabulário personalizado para que apareçam com a grafia correta.

</details>

<details><summary><strong>Qual é o tamanho do download na configuração inicial?</strong></summary>

<br>

> Depende do seu computador. O Yogurt configura primeiro a transcrição e depois baixa os modelos de geração de notas selecionados para o seu computador. Você já pode gravar assim que a configuração termina, e pode gerar notas e fazer perguntas offline assim que o modelo de notas estiver pronto.

</details>

<details><summary><strong>Como conecto meu app de assistente de IA?</strong></summary>

<br>

> Em **Configurações → Apps de IA**, ative o acesso, copie o comando auxiliar e adicione-o como servidor MCP local no app do seu assistente. O acesso vem desativado por padrão. O app pode ler suas reuniões (incluindo o evento do calendário e os nomes e e-mails dos participantes), notas e transcrições, mas não pode alterá-las. Ele pode enviar o conteúdo que lê ao próprio modelo online. Para impedir novas leituras, desative o acesso no Yogurt.

</details>

<details><summary><strong>Outros apps podem ler minhas notas via MCP?</strong></summary>

<br>

> O acesso fica desativado até você habilitá-lo em **Configurações → Apps de IA**. Os apps recebem acesso somente de leitura às reuniões (incluindo o evento do calendário e os nomes e e-mails dos participantes), às notas e às transcrições. No Mac e no Linux, o Yogurt usa um socket na pasta do seu perfil com permissões `0600`, de modo que apenas sua conta de usuário pode abri-lo. No Windows, o Yogurt usa um pipe nomeado que recebe um novo nome aleatório a cada inicialização, e esse nome fica armazenado apenas na pasta do seu perfil. Como não há um token por app, qualquer app executado na sua conta pode ler os dados enquanto o acesso estiver ativado. Nas Configurações, os apps conectados aparecem com os nomes que eles mesmos informam.

</details>

<details><summary><strong>Quais modelos de IA o Yogurt usa?</strong></summary>

<br>

> A transcrição usa o Parakeet TDT 0.6B v3 (NVIDIA, CC BY 4.0) para os 25 idiomas que ele cobre e o Whisper para os demais, ambos via whisper.cpp, com a versão large-v3-turbo do Whisper ou um modelo menor, dependendo do computador. Nos Macs compatíveis, o Apple SpeechAnalyzer fornece a transcrição ao vivo, enquanto o Parakeet ou o Whisper gera a versão que fica salva. Depois da reunião, o Yogurt distingue pela voz os participantes do outro lado da chamada com o TitaNet Large (NVIDIA, CC BY 4.0), usando o sherpa-onnx e o ONNX Runtime. Para gerar resumos e respostas, o Yogurt usa um modelo local de pesos abertos das famílias Gemma 4, gpt-oss ou Qwen3, escolhido de acordo com o seu hardware e executado pelo llama.cpp. O app usa Electron e dispensa uma conta.

</details>

<details><summary><strong>Quais idiomas o Yogurt aceita?</strong></summary>

<br>

> Por padrão, a opção **Idioma falado** usa apenas o inglês. Para usar outros idiomas, selecione **Outro idioma** em **Configurações → Gravação e notas → Idioma** ou no menu **Inglês** abaixo da nota, antes ou durante a gravação. A opção começa no modo **Automático**, que identifica o idioma pela fala, mas, se todas as suas reuniões forem no mesmo idioma, você pode escolhê-lo na lista de 99 idiomas. Quando você escolhe um idioma, o Yogurt usa essa escolha em toda a transcrição, sem risco de transcrever um trecho em outro idioma por engano.
>
> No modo Automático, cada lado da chamada pode falar seu próprio idioma, e o Yogurt acompanha a conversa mesmo quando alguém muda de idioma no meio da reunião. Os resumos seguem o idioma principal da reunião ou o que você escolher em **Configurações → Idioma do resumo**. No painel Perguntar, as respostas seguem o idioma da sua pergunta. Nas Configurações, você também pode escolher entre 32 idiomas para a interface do app.

</details>

<details><summary><strong>Com quais apps de chamada o Yogurt funciona?</strong></summary>

<br>

> Você pode gravar chamadas em qualquer app porque o Yogurt captura o áudio do microfone e do sistema. O Yogurt detecta chamadas no Zoom, no Teams e no Meet. No Mac, se você conceder a permissão de Acessibilidade, o Yogurt também consegue ler os nomes dos participantes quando o app da chamada mostra quem está falando.

</details>

<details><summary><strong>O Yogurt faz diarização e reconhecimento de falantes (speaker diarization e speaker recognition)?</strong></summary>

<br>

> Sim, em reuniões presenciais. Quando você grava uma sala com um único microfone, o Yogurt diferencia as pessoas pela voz depois da reunião (diarização de falantes) e as identifica como Speaker 1, Speaker 2 e assim por diante. Nas chamadas, o seu lado e o outro lado já são gravados separadamente, e os nomes vêm do Zoom, Teams e Meet; quando o app de chamadas não mostra quem está falando, a linha aparece como “Outros”. Tudo roda no seu computador com um modelo pequeno, de cerca de 100 MB, e as vozes não são guardadas depois da reunião. Ative ou desative **Diferenciar quem fala** em **Ajustes**.

</details>

<details><summary><strong>Como o Yogurt sabe que uma chamada começou?</strong></summary>

<br>

> Ele verifica quais apps estão usando o microfone. Para chamadas no navegador, também verifica o título da aba ou se há um evento no calendário com horário próximo e link de chamada. Quando detecta a chamada, o Yogurt oferece a opção de gravar, e a gravação só começa se você aceitar.

</details>

<details><summary><strong>Como conecto meu calendário?</strong></summary>

<br>

> No Mac, permita o acesso ao Calendário nas Configurações. O Yogurt lê os calendários que já estão no computador e deixa você escolher quais exibir. Você não precisa entrar na sua conta de calendário pelo Yogurt.

</details>

## Suporte

- [Ajuda](docs/README.md)
- [Discord](https://yogurt.so/discord)
- [Relatar um bug](https://github.com/FrigadeHQ/yogurt/issues)

## Desenvolvimento

- [Compilar e executar localmente](docs/building.md)
- [Como contribuir](CONTRIBUTING.md)

---

Feito pela [Frigade](https://frigade.com?utm_source=github&utm_medium=readme&utm_campaign=yogurt), sob a [licença MIT](LICENSE).