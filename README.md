# Discord Music Bot

Bot de música para Discord com suporte a YouTube, Spotify, SoundCloud e Deezer (faixas, álbuns e playlists), usando slash commands.

## Recursos

- Suporte a links e busca por texto do YouTube, Spotify, SoundCloud e Deezer, com identificação automática da plataforma de origem.
- Playlists do YouTube, Spotify e SoundCloud podem ser adicionadas diretamente à fila. Para Spotify e Deezer, a playlist inteira é enfileirada de imediato e a correspondência no YouTube é resolvida sob demanda, no momento da reprodução — isso evita lentidão e rate limit.
- Comandos de controle: pause, resume, skip, stop, volume, shuffle e loop (desativado / música atual / fila).
- Embed com thumbnail e barra de progresso em tempo real no comando `nowplaying`.
- Extração de áudio via yt-dlp (youtube-dl-exec).
- Desconecta do canal de voz automaticamente após 2 minutos de inatividade.

## Pré-requisitos

- Node.js 18 ou superior (testado em 20, 22 e 24).
- FFmpeg — instalado automaticamente pelo pacote `ffmpeg-static` na maioria dos sistemas.
- Suporte à criptografia DAVE (E2EE de voz do Discord), via `@discordjs/voice` atualizado e `@snazzah/davey`.

## Instalação

```bash
git clone https://github.com/nicolasaj0/Discord-Music-Bot
cd DiscordBot
npm install
```

Copie o arquivo de exemplo de variáveis de ambiente e preencha com as credenciais do bot:

```bash
cp .env.example .env
```

```env
DISCORD_TOKEN=seu_token_aqui
CLIENT_ID=seu_client_id_aqui
```

## Configuração no Discord Developer Portal

1. Crie uma aplicação em [discord.com/developers/applications](https://discord.com/developers/applications) e copie o Application ID (`CLIENT_ID`).
2. Na aba **Bot**, clique em **Add Bot** e depois em **Reset Token** para gerar o `DISCORD_TOKEN`. Não compartilhe esse token; se vazar, resete-o imediatamente.
3. Ainda na aba **Bot**, em **Privileged Gateway Intents**, ative *Presence Intent*, *Server Members Intent* e *Message Content Intent*.
4. Na aba **OAuth2 > URL Generator**, marque os escopos `bot` e `applications.commands`. Em **Bot Permissions**, marque:
   - Texto: `Send Messages`, `Embed Links`, `Read Message History`
   - Voz: `Connect`, `Speak`, `Use Voice Activity`
5. Use a URL gerada para adicionar o bot ao servidor.

## Rodando o bot

Registrar os slash commands (necessário na primeira execução ou após alterar comandos):

```bash
npm run deploy
```

Iniciar o bot:

```bash
npm start
```

## Comandos

| Comando | Descrição |
| --- | --- |
| `/play <busca>` | Toca uma música ou playlist a partir de busca por texto ou link (YouTube, Spotify, SoundCloud, Deezer). |
| `/skip` | Pula a música atual. |
| `/pause` | Pausa a reprodução. |
| `/resume` | Retoma a reprodução. |
| `/stop` | Para a reprodução, limpa a fila e desconecta do canal de voz. |
| `/queue` | Lista as próximas músicas na fila. |
| `/nowplaying` | Mostra a música atual com barra de progresso. |
| `/volume <valor>` | Define o volume (0–100). |
| `/loop <modo>` | Define o modo de repetição: `off`, `track` ou `queue`. |
| `/shuffle` | Embaralha a fila. |

## Solução de problemas

**Bot entra no canal de voz mas não toca áudio**
Verifique se `@discordjs/voice` está na versão 0.19.2 ou superior e se `@snazzah/davey` está instalado (necessário para a criptografia DAVE, obrigatória no Discord). Confira também se as portas UDP 50000–65535 estão liberadas na rede/hospedagem.

**Erro `TypeError: Invalid URL` ao iniciar o stream**
Geralmente indica falha do `play-dl` em obter os dados de mídia após mudanças no YouTube. O bot usa `yt-dlp` para contornar isso — mantenha as dependências atualizadas.

## Licença

MIT. Veja o arquivo [LICENSE](LICENSE).
