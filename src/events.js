// Canal de eventos do servidor para a tela (Server-Sent Events).
import { EventEmitter } from 'node:events';

export const bus = new EventEmitter();
bus.setMaxListeners(50);

/** type: 'message' (nova mensagem), 'message-updated' (mídia/transcrição), 'whatsapp' (status) */
export function emit(type, data = {}) {
  bus.emit('event', { type, at: new Date().toISOString(), ...data });
}
