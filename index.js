const path = require('node:path');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* sin .env: se usan variables del sistema */ }

const {
  Client, Events, GatewayIntentBits, InteractionContextType, Partials,
} = require('discord.js');
const { PERMISOS_BOT } = require('./permisos');
const { privado, problemaRol, log, COLOR } = require('./util');
const bienvenida = require('./features/bienvenida');
const tickets = require('./features/tickets');
const admin = require('./features/admin');
const test = require('./features/test');
const sorteos = require('./features/sorteos');
const tareas = require('./features/tareas');
const verificacion = require('./features/verificacion');
const mensajes = require('./features/mensajes');
const automod = require('./features/automod');
const groserias = require('./features/groserias');
const ayuda = require('./features/ayuda');
const sync = require('./features/sync');
const syncApi = require('./sync/servidor');
const comandosSync = require('./commands/sync');
const extras = require('./features/extras');
const web = require('./web/servidor');

const comandos = new Map(
  ['administracion', 'tickets', 'moderacion', 'general', 'comunidad', 'configurar', 'sync']
    .flatMap((f) => require(`./commands/${f}`))
    .map((c) => [c.data.name, c]),
);
const definiciones = () => [...comandos.values()].map((c) => c.data.setContexts(InteractionContextType.Guild).toJSON());

const token = process.env.DISCORD_TOKEN;
if (!token || token === 'pega_aqui_tu_token') {
  console.error('Falta DISCORD_TOKEN. Copia .env.example como .env y pega tu token.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // privilegiado: bienvenidas y despedidas
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // privilegiado: automod y transcripciones
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildVoiceStates, // salas de voz temporales
  ],
  partials: [Partials.GuildMember],
  allowedMentions: { parse: [] }, // nada de menciones masivas por accidente
});

const registrar = (guild) => guild.commands.set(definiciones())
  .then(() => console.log(`Comandos registrados en ${guild.name}`))
  .catch((e) => console.error(`No se pudieron registrar comandos en ${guild.name}: ${e.message}`));

client.once(Events.ClientReady, async () => {
  console.log(`✅ Conectado como ${client.user.tag}`);
  console.log(`🔗 Invitación: ${client.generateInvite({ scopes: ['bot', 'applications.commands'], permissions: Object.values(PERMISOS_BOT) })}`);
  for (const guild of client.guilds.cache.values()) await registrar(guild);
  repetir(10_000, () => sorteos.revisar(client));
  repetir(15_000, () => tareas.revisar(client));
  repetir(30_000, () => tickets.revisar(client));
  repetir(10 * 60_000, () => extras.revisar(client));
  extras.revisar(client).catch(console.error);
  web.iniciar(client);
  syncApi.iniciar(client);
  repetir(5 * 60_000, () => sync.revisar(client));
  groserias.delArchivo(); // informa en consola cuántas palabras hay
});

// Ejecuta una revisión periódica sin que se solape consigo misma.
function repetir(ms, fn) {
  let ocupado = false;
  setInterval(async () => {
    if (ocupado) return;
    ocupado = true;
    await fn().catch(console.error);
    ocupado = false;
  }, ms);
}

async function manejar(i) {
  // Las calificaciones llegan por mensaje privado.
  if ((i.isButton() || i.isModalSubmit()) && i.customId.startsWith('cal:')) return tickets.calificar(i);
  if (!i.inGuild()) return;
  if (i.isAutocomplete()) return comandos.get(i.commandName)?.autocomplete?.(i);
  if (i.isChatInputCommand()) {
    if (await automod.revisarComando(i)) return;
    return comandos.get(i.commandName)?.run(i);
  }
  if (!i.isMessageComponent() && !i.isModalSubmit()) return;

  const [grupo, accion, arg] = i.customId.split(':');
  if (grupo === 'ayuda') return ayuda.componente(i);
  if (grupo === 'sync') return comandosSync.componente(i);
  if (grupo === 'adm') return admin.componente(i, accion, arg);
  if (grupo === 'test') return test.componente(i, accion);
  if (grupo === 'sorteo') return sorteos.participar(i);
  if (grupo === 'tk') return tickets.componente(i, accion, arg);
  if (grupo === 'ver') return verificacion.componente(i, accion, arg);
  if (grupo === 'roles') {
    const rol = i.guild.roles.cache.get(i.values[0]);
    const problema = problemaRol(rol);
    if (problema) return privado(i, `❌ No puedo asignar ese rol: ${problema}.`);
    const tiene = i.member.roles.cache.has(rol.id);
    await (tiene ? i.member.roles.remove(rol) : i.member.roles.add(rol));
    await privado(i, tiene ? `➖ Te quité <@&${rol.id}>.` : `➕ Ahora tienes <@&${rol.id}>.`);
    await i.message.edit({ components: i.message.components }).catch(() => {});
  }
  // "anuncio" y "pub" los gestiona el propio comando /anuncio.
}

client.on(Events.InteractionCreate, async (i) => {
  try {
    await manejar(i);
  } catch (error) {
    console.error('Error en interacción:', error);
    if (i.isRepliable()) await privado(i, '❌ Algo falló. Revisa los permisos del bot y la consola.').catch(() => {});
  }
});

const seguro = (fn) => (...args) => Promise.resolve(fn(...args)).catch(console.error);
client.on(Events.GuildCreate, seguro(registrar));
client.on(Events.GuildMemberUpdate, seguro((anterior, actual) => sync.registrarCambioDiscord(anterior, actual)));
client.on(Events.GuildMemberAdd, seguro(async (member) => {
  await extras.antiraid(member);
  await bienvenida.alEntrar(member);
  await sync.aplicar(member.guild, member.id); // recupera sus roles de Minecraft
}));
client.on(Events.VoiceStateUpdate, seguro(extras.alCambiarVoz));
client.on(Events.GuildMemberRemove, seguro(bienvenida.alSalir));
client.on(Events.MessageCreate, seguro(mensajes.alCrear));
client.on(Events.MessageUpdate, seguro(mensajes.alEditar));
client.on(Events.ChannelDelete, seguro(tickets.alBorrarCanal));
client.on(Events.MessageDelete, seguro((m) => {
  if (!m.guild || !m.author || m.author.bot) return; // solo mensajes que el bot tenía en memoria
  return log(m.guild, '🗑️ Mensaje borrado', `**Autor:** <@${m.author.id}>\n**Canal:** <#${m.channelId}>\n${(m.content || '*(sin texto)*').slice(0, 1500)}`, COLOR.error);
}));
client.on(Events.Error, console.error);
process.on('unhandledRejection', console.error);

client.login(token).catch((e) => {
  console.error(`No se pudo iniciar sesión: ${e.message}`);
  if (/disallowed intents/i.test(e.message)) console.error('Activa "Server Members Intent" y "Message Content Intent" en el portal de desarrolladores.');
  process.exit(1);
});
