import { 
  joinVoiceChannel, 
  createAudioPlayer, 
  createAudioResource, 
  AudioPlayerStatus, 
  VoiceConnectionStatus,
  StreamType,
  demuxProbe,
  entersState
} from '@discordjs/voice';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import play from 'play-dl';
import youtubedl from 'youtube-dl-exec';
import fs from 'fs';
import { createMusicEmbed, createErrorEmbed, createInfoEmbed } from '../utils/embeds.js';

// Cacheia a verificação de disco para evitar I/O bloqueante a cada música
const HAS_COOKIES = fs.existsSync('./cookies.txt');

// Botões do Painel do DJ reutilizados em todas as faixas
const DJ_PANEL_ROW = new ActionRowBuilder().addComponents(
  new ButtonBuilder()
    .setCustomId('btn_play_pause')
    .setLabel('⏯️ Pausar/Tocar')
    .setStyle(ButtonStyle.Primary),
  new ButtonBuilder()
    .setCustomId('btn_skip')
    .setLabel('⏭️ Pular')
    .setStyle(ButtonStyle.Secondary),
  new ButtonBuilder()
    .setCustomId('btn_shuffle')
    .setLabel('🔀 Embaralhar')
    .setStyle(ButtonStyle.Secondary),
  new ButtonBuilder()
    .setCustomId('btn_loop')
    .setLabel('🔁 Repetir')
    .setStyle(ButtonStyle.Secondary),
  new ButtonBuilder()
    .setCustomId('btn_stop')
    .setLabel('⏹️ Parar')
    .setStyle(ButtonStyle.Danger)
);

export class GuildQueue {
  constructor(guildId, manager) {
    this.guildId = guildId;
    this.manager = manager;
    this.tracks = [];
    this.currentTrack = null;
    this.loopMode = 'off'; // 'off', 'track', 'queue'
    this.volume = 1.0; // 0.0 a 1.0 (padrão 100% para habilitar passthrough WebmOpus sem FFmpeg)
    this.connection = null;
    this.player = null;
    this.textChannel = null;
    this.channelName = '';
    this.idleTimeout = null;
    this.preResolveTimeout = null;
    this.audioProcess = null; // Processo do yt-dlp ativo
  }

  /**
   * Conecta a um canal de voz
   * @param {VoiceChannel} channel 
   * @param {TextChannel} textChannel 
   */
  join(channel, textChannel) {
    this.textChannel = textChannel;
    this.channelName = channel.name;
    this.clearIdleTimeout();

    const hasActiveConnection =
      this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed;

    if (hasActiveConnection && this.connection.joinConfig?.channelId === channel.id) {
      if (this.player) {
        this.connection.subscribe(this.player);
      }
      return;
    }

    const prevConnection = this.connection;
    this.connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
    });

    // Registra listeners apenas quando uma nova instância de conexão é criada
    if (this.connection !== prevConnection) {
      this.connection.on('stateChange', (oldState, newState) => {
        console.log(`[Conexão Voz] Canal ${this.channelName}: ${oldState.status} -> ${newState.status}`);
      });

      // Captura erros no socket de voz para evitar exceções não tratadas
      this.connection.on('error', (error) => {
        console.error(`[Conexão Voz] Erro no socket da guild ${this.guildId}:`, error.message);
      });

      // Monitora desconexões
      this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
        try {
          // Tenta se reconectar automaticamente se for uma desconexão temporária
          await Promise.race([
            entersState(this.connection, VoiceConnectionStatus.Signalling, 5000),
            entersState(this.connection, VoiceConnectionStatus.Connecting, 5000),
          ]);
        } catch (error) {
          // Desconexão real: limpa a fila
          this.destroy();
        }
      });
    }

    // Cria o player de áudio se não existir
    if (!this.player) {
      this.player = createAudioPlayer();

      // Monitora o estado do player
      this.player.on('stateChange', (oldState, newState) => {
        console.log(`[Player Áudio]: ${oldState.status} -> ${newState.status}`);
      });

      // Evento de finalização de faixa
      this.player.on(AudioPlayerStatus.Idle, () => {
        this.handleTrackEnd();
      });

      // Evento de erro de áudio
      this.player.on('error', (error) => {
        console.error(`Erro no player de áudio na guild ${this.guildId}:`, error);
        if (this.textChannel) {
          this.textChannel.send({ 
            embeds: [createErrorEmbed(`Ocorreu um erro ao reproduzir a música: **${error.message}**. Pulando para a próxima.`)] 
          }).catch(console.error);
        }
        this.handleTrackEnd(true); // Pula em caso de erro
      });
    }

    this.connection.subscribe(this.player);
  }

  /**
   * Adiciona uma música à fila
   * @param {object} track 
   */
  addTrack(track) {
    this.tracks.push(track);
    this.clearIdleTimeout();
    if (!this.currentTrack) {
      this.playNext();
    }
  }

  /**
   * Adiciona várias músicas (playlists) à fila
   * @param {Array} tracks 
   */
  addTracks(tracks) {
    this.tracks.push(...tracks);
    this.clearIdleTimeout();
    if (!this.currentTrack) {
      this.playNext();
    }
  }

  /**
   * Toca a próxima música na fila
   */
  async playNext() {
    if (this.tracks.length === 0) {
      this.currentTrack = null;
      this.player?.stop();
      this.startIdleTimeout();
      return;
    }

    this.currentTrack = this.tracks.shift();
    this.clearIdleTimeout();

    try {
      // Resolve o link do YouTube se for uma faixa não resolvida (ex: Spotify)
      if (this.currentTrack.unresolved) {
        const searchQuery = `${this.currentTrack.title} ${this.currentTrack.author}`;
        const searchResults = await play.search(searchQuery, { limit: 1 });
        if (searchResults && searchResults.length > 0) {
          this.currentTrack.url = searchResults[0].url;
          this.currentTrack.unresolved = false;
          if (searchResults[0].thumbnails && searchResults[0].thumbnails[0]) {
            this.currentTrack.thumbnail = searchResults[0].thumbnails[0].url;
          }
        } else {
          throw new Error('Nenhum vídeo correspondente encontrado no YouTube.');
        }
      }

      // Garante que a conexão de voz está pronta antes de enviar o stream
      if (this.connection) {
        try {
          await entersState(this.connection, VoiceConnectionStatus.Ready, 5000);
        } catch (e) {
          console.warn(`[Voz] Conexão de voz não ficou pronta em 5s na guild ${this.guildId}. Tentando mesmo assim.`);
        }
      }

      // Mata o processo de áudio anterior se ainda estiver ativo
      if (this.audioProcess) {
        try {
          this.audioProcess.kill();
        } catch (e) {}
        this.audioProcess = null;
      }

      // Obtém o stream através do youtube-dl-exec (yt-dlp)
      const ytOptions = {
        output: '-',
        format: 'bestaudio[ext=webm]/bestaudio/best',
        limitRate: '1M',
        noPlaylist: true,
        jsRuntimes: ['deno', 'node']
      };

      if (HAS_COOKIES) {
        ytOptions.cookies = './cookies.txt';
      }

      const subprocess = youtubedl.exec(this.currentTrack.url, ytOptions);

      let stderrOutput = '';
      subprocess.stderr?.on('data', (chunk) => {
        stderrOutput += chunk.toString();
      });

      // Evita o erro de Unhandled Promise Rejection (e flood de binários no log) quando o processo é finalizado ou morto
      subprocess.catch((err) => {
        if (subprocess.killed || err.signal === 'SIGTERM' || err.signal === 'SIGKILL' || (err.message && (err.message.includes('SIGTERM') || err.message.includes('SIGKILL')))) return;
        const details = (err.stderr || stderrOutput || err.message || '').trim();
        console.error(`[yt-dlp] Processo finalizado com erro:\n${details}`);
      });

      this.audioProcess = subprocess;

      subprocess.on('error', (err) => {
        console.error(`Erro no processo do yt-dlp da guild ${this.guildId}:`, err);
      });

      const resource = await this._createResourceForStream(subprocess, () => stderrOutput);

      // Aborta caso a faixa tenha sido pulada ou parada durante o demuxProbe
      if (this.audioProcess !== subprocess || !this.player) {
        return;
      }

      this.player.play(resource);

      // Pré-resolve a próxima faixa após 5s para dar tempo do buffer de áudio estabilizar na VM
      this.clearPreResolveTimeout();
      this.preResolveTimeout = setTimeout(() => {
        this.preResolveNextTrack();
        this.preResolveTimeout = null;
      }, 5000);

      // Envia notificação de reprodução com botões (Painel do DJ 2.0)
      if (this.textChannel && this.currentTrack) {
        this.textChannel.send({
          embeds: [createMusicEmbed(this.currentTrack, 'Tocando Agora', this.currentTrack.requestedBy)],
          components: [DJ_PANEL_ROW]
        }).catch(console.error);
      }
    } catch (error) {
      console.error('Erro ao iniciar stream:', error);
      if (this.textChannel) {
        this.textChannel.send({
          embeds: [createErrorEmbed(`Não foi possível tocar **${this.currentTrack?.title || 'a música'}**. Erro: ${error.message}`)]
        }).catch(console.error);
      }
      this.playNext(); // Tenta a próxima se falhar
    }
  }

  /**
   * Trata o final de uma música (Idle)
   * @param {boolean} forceSkip - Se foi pulado manualmente
   */
  handleTrackEnd(forceSkip = false) {
    if (!forceSkip && this.currentTrack) {
      if (this.loopMode === 'track') {
        // Recoloca a mesma música na frente da fila
        this.tracks.unshift(this.currentTrack);
      } else if (this.loopMode === 'queue') {
        // Envia a música tocada para o fim da fila
        this.tracks.push(this.currentTrack);
      }
    }

    this.playNext();
  }

  /**
   * Pula a música atual
   */
  skip() {
    this.clearPreResolveTimeout();
    if (!this.currentTrack) return false;
    
    if (this.audioProcess) {
      try {
        this.audioProcess.kill();
      } catch (e) {}
      this.audioProcess = null;
    }

    this.player?.stop(); // Isso vai disparar o evento Idle e consequentemente o handleTrackEnd
    return true;
  }

  /**
   * Pausa a música
   */
  pause() {
    if (this.player && this.player.state.status === AudioPlayerStatus.Playing) {
      return this.player.pause();
    }
    return false;
  }

  /**
   * Retoma a música
   */
  resume() {
    if (this.player && this.player.state.status === AudioPlayerStatus.Paused) {
      return this.player.unpause();
    }
    return false;
  }

  /**
   * Para a reprodução, limpa tudo e desconecta
   */
  stop() {
    this.destroy();
  }

  /**
   * Define o volume da música
   * @param {number} vol - Volume de 0 a 100
   */
  setVolume(vol) {
    this.volume = vol / 100;
    if (this.player?.state?.resource?.volume) {
      this.player.state.resource.volume.setVolume(this.volume);
    }
    return true;
  }

  /**
   * Define o modo de repetição
   * @param {string} mode - 'off', 'track' ou 'queue'
   */
  setLoopMode(mode) {
    if (['off', 'track', 'queue'].includes(mode)) {
      this.loopMode = mode;
      return true;
    }
    return false;
  }

  /**
   * Embaralha a fila de músicas
   */
  shuffle() {
    if (this.tracks.length < 2) return false;
    for (let i = this.tracks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.tracks[i], this.tracks[j]] = [this.tracks[j], this.tracks[i]];
    }
    return true;
  }

  /**
   * Inicia o timer para desconectar em caso de inatividade (2 minutos)
   */
  startIdleTimeout() {
    this.clearIdleTimeout();
    this.idleTimeout = setTimeout(() => {
      if (this.textChannel) {
        this.textChannel.send({
          embeds: [createInfoEmbed('Inatividade', 'Saindo do canal de voz devido à inatividade.')]
        }).catch(console.error);
      }
      this.destroy();
    }, 120000); // 2 minutos
  }

  /**
   * Limpa o timer de inatividade
   */
  clearIdleTimeout() {
    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = null;
    }
  }

  /**
   * Resolve em segundo plano a URL da próxima música da fila se ela for não resolvida (ex: Spotify)
   */
  async preResolveNextTrack() {
    if (this.tracks.length > 0 && this.tracks[0].unresolved) {
      const nextTrack = this.tracks[0];
      try {
        const searchQuery = `${nextTrack.title} ${nextTrack.author}`;
        const searchResults = await play.search(searchQuery, { limit: 1 });
        if (searchResults && searchResults.length > 0) {
          nextTrack.url = searchResults[0].url;
          nextTrack.unresolved = false;
          if (searchResults[0].thumbnails && searchResults[0].thumbnails[0]) {
            nextTrack.thumbnail = searchResults[0].thumbnails[0].url;
          }
        }
      } catch (e) {
        // Silenciosamente ignora falha de pré-resolução, será tentado novamente no playNext
      }
    }
  }

  /**
   * Limpa o timer de pré-resolução
   */
  clearPreResolveTimeout() {
    if (this.preResolveTimeout) {
      clearTimeout(this.preResolveTimeout);
      this.preResolveTimeout = null;
    }
  }

  /**
   * Calcula o tempo estimado em milissegundos até que uma música no índice desejado toque.
   * @param {number} [trackIndex] - O índice da música na fila (opcional, por padrão o fim da fila)
   * @returns {number} - Tempo em milissegundos
   */
  getEstimatedTimeUntil(trackIndex) {
    if (!this.currentTrack) return 0;
    
    let totalMs = 0;
    
    // Tempo restante da música atual tocando
    const playbackDuration = this.player?.state?.resource?.playbackDuration || 0;
    const currentRemaining = Math.max(0, this.currentTrack.duration - playbackDuration);
    totalMs += currentRemaining;
    
    // Soma a duração das músicas na fila até o índice especificado
    const limit = trackIndex !== undefined ? trackIndex : this.tracks.length;
    for (let i = 0; i < limit; i++) {
      totalMs += this.tracks[i].duration || 0;
    }
    
    return totalMs;
  }

  /**
   * Cria o AudioResource usando passthrough WebmOpus/OggOpus quando volume === 1.0,
   * evitando FFmpeg e re-encode do opusscript na VM. Ativa inlineVolume apenas se != 1.0.
   * @param {object} subprocess
   * @param {Function} [getStderr]
   */
  async _createResourceForStream(subprocess, getStderr = () => '') {
    if (this.volume !== 1.0) {
      const resource = createAudioResource(subprocess.stdout, {
        inputType: StreamType.Arbitrary,
        inlineVolume: true
      });
      resource.volume.setVolume(this.volume);
      return resource;
    }

    try {
      const { stream, type } = await demuxProbe(subprocess.stdout, 4096);

      // Se o yt-dlp encerrou sem emitir nenhum byte (ex: HTTP 403 ou cookies expirados), falha explicitamente
      if (stream.readableLength === 0 && !subprocess.killed) {
        await Promise.race([
          subprocess.catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 300))
        ]);
        const stderrLines = getStderr()
          .split(/\r?\n/)
          .filter((line) => line.includes('ERROR:'))
          .join(' | ');
        throw new Error(stderrLines || 'yt-dlp encerrou sem retornar dados de áudio.');
      }

      return createAudioResource(stream, {
        inputType: type,
        inlineVolume: false
      });
    } catch (error) {
      if (subprocess.exitCode && subprocess.exitCode !== 0) {
        throw error;
      }
      if (subprocess.stdout.readableEnded && subprocess.stdout.readableLength === 0) {
        throw error;
      }
      return createAudioResource(subprocess.stdout, {
        inputType: StreamType.Arbitrary,
        inlineVolume: false
      });
    }
  }

  /**
   * Limpa e destroi a fila do servidor
   */
  destroy() {
    this.clearIdleTimeout();
    this.clearPreResolveTimeout();
    this.tracks = [];
    this.currentTrack = null;
    
    if (this.audioProcess) {
      try {
        this.audioProcess.kill();
      } catch (e) {}
      this.audioProcess = null;
    }

    this.player?.stop();
    this.player = null;

    if (this.connection) {
      this.connection.destroy();
      this.connection = null;
    }

    this.manager.deleteQueue(this.guildId);
  }
}
