/**
 * index.js - SmartBooker Telegram (completo con DB y recordatorios)
 * Dependencias: node-telegram-bot-api googleapis dayjs sqlite3 dotenv node-cron
 *
 * NOTA: No incluyas tu private key en el código. Usa .env y el archivo JSON.
 */

require("dotenv").config();
const axios = require("axios");
const Groq = require("groq-sdk");
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
const fs = require("fs");
const path = require("path");
const dayjs = require("dayjs");
const utc = require("dayjs/plugin/utc");
const timezone = require("dayjs/plugin/timezone");
const customParse = require("dayjs/plugin/customParseFormat");
const {
  addHistoryEntry,
  getHistoryByChatId,
  formatHistoryForTelegram
} = require("./historialClinico");
dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParse);
dayjs.tz.setDefault("America/Bogota");

const { google } = require("googleapis");
const TelegramBot = require("node-telegram-bot-api");
const sqlite3 = require("sqlite3").verbose();
const cron = require("node-cron");
const { analizarDientes, descargarFotoTelegram, formatearResultadoAnalisis } = require("./analizador_imagenes");

// ---------- Config desde .env ----------
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || null;
const GOOGLE_KEYFILE = process.env.GOOGLE_KEYFILE || "smartbooker-key.json";
const REMINDERS_ENABLED = (process.env.REMINDERS_ENABLED || "true") === "true";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if (!TELEGRAM_TOKEN) {
  console.error("Define TELEGRAM_TOKEN en .env");
  process.exit(1);
}

// ---------- Google Calendar setup ----------
const auth = new google.auth.GoogleAuth({
  keyFile: path.join(__dirname, GOOGLE_KEYFILE),
  scopes: ["https://www.googleapis.com/auth/calendar"],
});
const calendar = google.calendar({ version: "v3", auth });
const CALENDAR_ID = process.env.CALENDAR_ID || "primary"; // puedes poner tu correo aquí

// ---------- Clínica / servicios (definidos previamente) ----------
const DOCTORA = {
  name: process.env.DOCTOR_NAME,
  workDays: [1,2,3,4,5,6], // lunes..sabado
  openHour: 9,
  closeHour: 18,
  breakStart: 13,
  breakEnd: 14,
};

const SERVICE_CATALOG = [
 { category: "Consultas", services: [
  { id: "consulta_general", label: "Consulta general", duration: 20, costo: 50000, image_url: "images/URL_IMG_CONSULTA_GENERAL.jpg" },
  { id: "control_revision", label: "Control / Revisión", duration: 15, costo: 30000, image_url: "images/URL_IMG_CONTROL_REVISION.jpg" },
  { id: "urgencia", label: "Urgencia", duration: 20, costo: 80000, image_url: "images/URL_IMG_URGENCIA.jpg" },
 ]},
 { category: "Preventivos", services: [
  { id: "limpieza", label: "Limpieza dental (profilaxis)", duration: 30, costo: 60000, image_url: "images/URL_IMG_LIMPIEZA.jpg" },
  { id: "fluorizacion", label: "Fluorización", duration: 20, costo: 25000, image_url: "images/URL_IMG_FLUORIZACION.jpg" },
  { id: "sellantes", label: "Sellantes dentales", duration: 25, costo: 45000, image_url: "images/URL_IMG_SELLANTES.jpg" },
 ]},
 { category: "Restaurativos", services: [
  { id: "resina_peq", label: "Resina pequeña (1 sup.)", duration: 30, costo: 70000, image_url: "images/URL_IMG_RESINA_PEQ.jpg" },
  { id: "resina_med", label: "Resina mediana (2 sup.)", duration: 40, costo: 95000, image_url: "images/URL_IMG_RESINA_MED.jpg" },
  { id: "resina_grande", label: "Resina grande (3+ sup.)", duration: 50, costo: 120000, image_url: "images/URL_IMG_RESINA_GRANDE.jpg" },
 ]},
 { category: "Endodoncia", services: [
  { id: "endo_incisivo", label: "Endodoncia (incisivo/canino)", duration: 60, costo: 250000, image_url: "images/URL_IMG_ENDO_INCISIVO.jpg" },
  { id: "endo_premolar", label: "Endodoncia (premolar)", duration: 75, costo: 320000, image_url: "images/URL_IMG_ENDO_PREMOLAR.jpg" },
  { id: "endo_molar", label: "Endodoncia (molar)", duration: 90, costo: 400000, image_url: "images/URL_IMG_ENDO_MOLAR.jpg" },
 ]},
 { category: "Extracciones", services: [
  { id: "extr_simple", label: "Extracción simple", duration: 25, costo: 65000, image_url: "images/URL_IMG_EXTR_SIMPLE.jpg" },
  { id: "extr_comp", label: "Extracción complicada", duration: 45, costo: 110000, image_url: "images/URL_IMG_EXTR_COMP.jpg" },
 ]},
 { category: "Estética", services: [
  { id: "blanqueamiento", label: "Blanqueamiento dental", duration: 60, costo: 180000, image_url: "images/URL_IMG_BLANQUEAMIENTO.jpg" },
  { id: "carillas", label: "Carillas de resina", duration: 50, costo: 150000, image_url: "images/URL_IMG_CARILLAS.jpg" },
  { id: "diseno_sonrisa", label: "Diseño de sonrisa", duration: 60, costo: 200000, image_url: "images/URL_IMG_DISENO_SONRISA.jpg" },
 ]},
 { category: "Ortodoncia", services: [
  { id: "control_ortho", label: "Control de ortodoncia", duration: 20, costo: 40000, image_url: "images/URL_IMG_CONTROL_ORTHO.jpg" },
  { id: "colocar_brackets", label: "Colocación de brackets", duration: 60, costo: 500000, image_url: "images/URL_IMG_COLOCAR_BRACKETS.jpg" },
 ]},
];

function findServiceById(id) {
  for (const cat of SERVICE_CATALOG) {
    for (const s of cat.services) if (s.id === id) return { ...s, category: cat.category };
  }
  return null;
}
/**
 * Actualiza el nombre completo del cliente en la base de datos.
 * Si el cliente no existe, inserta un nuevo registro.
 * @param {string} chatId - El ID del chat de Telegram.
 * @param {string} name - El nombre completo del cliente.
 * @returns {Promise<void>}
 */
function updateClientName(chatId, name) {
    return new Promise((resolve, reject) => {
        // Usamos una sentencia INSERT OR REPLACE para asegurar que siempre haya un registro.
        // Si el chatId ya existe, se actualiza (reemplaza) el registro con la nueva información.
        // Asume que la tabla 'clients' tiene chatId como clave (o es UNIQUE).
        const sql = `
            INSERT INTO clients (chatId, clientName) 
            VALUES (?, ?)
            ON CONFLICT(chatId) DO UPDATE SET 
                clientName = excluded.clientName;
        `;
        db.run(sql, [chatId, name], function(err) {
            if (err) {
                console.error(`Error actualizando el nombre del cliente ${chatId}:`, err);
                return reject(err);
            }
            resolve();
        });
    });
}
/**
 * Actualiza el número de teléfono del cliente en la base de datos.
 * Si el cliente no existe, inserta un nuevo registro.
 * @param {string} chatId - El ID del chat de Telegram.
 * @param {string} phone - El número de teléfono del cliente.
 * @returns {Promise<void>}
 */
function updateClientPhone(chatId, phone) {
    return new Promise((resolve, reject) => {
        // Usamos INSERT OR REPLACE, similar a la anterior, pero actualizando el teléfono.
        const sql = `
            INSERT INTO clients (chatId, clientPhone) 
            VALUES (?, ?)
            ON CONFLICT(chatId) DO UPDATE SET 
                clientPhone = excluded.clientPhone;
        `;
        db.run(sql, [chatId, phone], function(err) {
            if (err) {
                console.error(`Error actualizando el teléfono del cliente ${chatId}:`, err);
                return reject(err);
            }
            resolve();
        });
    });
}
// ---------- Helper: Obtener información completa del cliente ----------
function getClientInfo(chatId) {
    return new Promise((resolve, reject) => {
        // Asumiendo que la tabla clients se creó correctamente
        db.get(`SELECT * FROM clients WHERE chatId = ?`, [chatId], (err, row) => {
            if (err) return reject(err);
            resolve(row);
        });
    });
}
// ---------- Create event & persist to DB (AHORA CON COSTO) ----------
async function createAppointment(chatId, clientName, serviceId, serviceLabel, startDayjs, duration, costo = 0) { // Agregamos costo como parámetro
    // create on google
    const endIso = startDayjs.add(duration, 'minute').toISOString();
    const eventBody = {
        summary: `${serviceLabel} - ${clientName}`,
        description: `Reservado por ${clientName} - Costo: ${new Intl.NumberFormat('es-CO').format(costo)}`, // Incluir costo en la descripción
        start: { dateTime: startDayjs.toISOString(), timeZone: "America/Bogota" },
        end: { dateTime: endIso, timeZone: "America/Bogota" },
        extendedProperties: { private: { chatId: String(chatId), serviceId, duration: String(duration), costo: String(costo) } }
    };

    const res = await calendar.events.insert({ calendarId: CALENDAR_ID, resource: eventBody });
    const created = res.data;

    return new Promise((resolve, reject) => {
        // *NOTA: Si tu tabla 'appointments' no tiene la columna 'costo', ignórala aquí.*
        db.run(
            `INSERT INTO appointments (eventId, chatId, clientName, serviceId, serviceLabel, startIso, endIso, duration, status, createdAt)
             VALUES (?,?,?,?,?,?,?,?,?,?)`,
            [created.id, chatId, clientName, serviceId, serviceLabel, created.start.dateTime, created.end.dateTime, duration, "CONFIRMED", new Date().toISOString()],
            function(err) {
                if (err) return reject(err);
                resolve({ appointmentId: this.lastID, event: created });
            }
        );
    });
}


// ---------- Función Central para Ejecutar la Reserva ----------
async function executeFinalBooking(chatId, ui) {
    console.log("DEBUG executeFinalBooking ui.pending:", ui.pending);

    const { date, serviceId, serviceLabel, duration, costo } = ui.pending;
    
    // Obtener la información completa del cliente (nombre y teléfono) de la DB
    const client = await getClientInfo(chatId); 

    if (!client || !client.clientName) {
        return bot.sendMessage(chatId, "Error: No se pudo obtener tu nombre. Por favor, reinicia el flujo con /start.");
    }
    
    try {
        // 1. Crear el evento en Google Calendar y guardar la cita en la DB local
        // Nota: Le pasamos 'costo' a createAppointment
        const created = await createAppointment(chatId, client.clientName, serviceId, serviceLabel, date, duration, costo); 

        // 2. Enviar mensaje de confirmación final
        const when = dayjs(created.event.start.dateTime).format("dddd DD MMM YYYY HH:mm");
        const confirmMsg = `🥳 ¡Tu cita ha sido reservada con éxito! 🥳\n\n` +
                           `*Servicio:* ${serviceLabel}\n` +
                           `*🗓 Fecha y Hora:* ${when }\n` +
                           `*💰 Costo: $* ${new Intl.NumberFormat('es-CO').format(costo)} \n` +
                           `*📞 Te contactaremos en:* ${client.clientPhone}\n\n` +
                           `¡Te esperamos!`;
        
        await bot.sendMessage(chatId, confirmMsg, { parse_mode: "Markdown" });
        
        // 3. Limpiar el estado de la UI
        ui.step = null;
        ui.pending = null;

    } catch (e) {
        console.error("Error en executeFinalBooking:", e);
        return bot.sendMessage(chatId, "❌ Lo sentimos, ocurrió un error al confirmar tu reserva. El horario pudo haberse ocupado.");
    }
}

// ---------- Base de datos SQLite ----------
const DBFILE = path.join(__dirname, "smartbooker.db");
const db = new sqlite3.Database(DBFILE);

// Crear tablas si no existen
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (
    chatId TEXT PRIMARY KEY,
    name TEXT,
    phone TEXT,
    createdAt TEXT
  );`);

  // Tabla de clientes usada por las funciones updateClientName/Phone
  db.run(`CREATE TABLE IF NOT EXISTS clients (
    chatId TEXT PRIMARY KEY NOT NULL,
    clientName TEXT,
    clientPhone TEXT,
    createdAt TEXT DEFAULT (datetime('now'))
  );`);

  db.run(`CREATE TABLE IF NOT EXISTS appointments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    eventId TEXT,            -- Google Calendar event id
    chatId TEXT,
    clientName TEXT,
    serviceId TEXT,
    serviceLabel TEXT,
    startIso TEXT,
    endIso TEXT,
    duration INTEGER,
    status TEXT DEFAULT 'CONFIRMED',
    createdAt TEXT
  );`);

  db.run(`CREATE TABLE IF NOT EXISTS reminders_sent (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    appointmentId INTEGER,
    kind TEXT, -- '24h' | '1h'
    sentAt TEXT
  );`);

  // optional admin blocks table
  db.run(`CREATE TABLE IF NOT EXISTS admin_blocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    startIso TEXT,
    endIso TEXT,
    reason TEXT
  );`);
});

// ---------- Telegram bot ----------
const bot = new TelegramBot(TELEGRAM_TOKEN, { polling: true });

// in-memory UI state per chat (small)
const uiState = {}; // uiState[chatId] = { step, pending: {...} }

// helper
function ensureUI(chatId) { if (!uiState[chatId]) uiState[chatId] = { step: null, pending: null }; return uiState[chatId]; }

// ---------- Helpers: business rules ----------
function extractDateTime(text) {
  if (!text) return null;
  text = text.toLowerCase();
  const isoMatch = text.match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  if (isoMatch) {
    const [ , y, m, d ] = isoMatch;
    const tm = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    let hour=9, minute=0;
    if (tm) {
      hour = parseInt(tm[1]); minute = tm[2] ? parseInt(tm[2]) : 0;
      const ampm = tm[3];
      if (ampm==='pm' && hour<12) hour+=12;
      if (ampm==='am' && hour===12) hour=0;
    }
    return dayjs(`${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')} ${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`, "YYYY-MM-DD HH:mm");
  }
  if (text.includes("mañana")) {
    const tm = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (!tm) return null;
    let hour=parseInt(tm[1]); let minute = tm[2] ? parseInt(tm[2]) : 0;
    const ampm = tm[3]; if (ampm==='pm' && hour<12) hour+=12; if (ampm==='am' && hour===12) hour=0;
    return dayjs().add(1,'day').hour(hour).minute(minute).second(0);
  }
  const days = { lunes:1, martes:2, miércoles:3, miercoles:3, jueves:4, viernes:5, sábado:6, sabado:6, domingo:0 };
  for (const k in days) if (text.includes(k)) {
    const tm = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (!tm) return null;
    let hour=parseInt(tm[1]); let minute = tm[2] ? parseInt(tm[2]) : 0;
    const ampm = tm[3]; if (ampm==='pm' && hour<12) hour+=12; if (ampm==='am' && hour===12) hour=0;
    let d = dayjs().day(days[k]); if (d.isBefore(dayjs(), 'day')) d = d.add(7,'day');
    return d.hour(hour).minute(minute).second(0);
  }
  const tm = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (tm) {
    let hour=parseInt(tm[1]); let minute = tm[2] ? parseInt(tm[2]) : 0;
    const ampm = tm[3]; if (ampm==='pm' && hour<12) hour+=12; if (ampm==='am' && hour===12) hour=0;
    return dayjs().hour(hour).minute(minute).second(0);
  }
  return null;
}

function withinWorkDay(d) {
  const dow = dayjs(d).day();
  return DOCTORA.workDays.includes(dow);
}
function withinWorkHours(d, duration) {
  const startHour = dayjs(d).hour() + dayjs(d).minute()/60;
  const end = dayjs(d).add(duration, 'minute');
  const endHour = end.hour() + end.minute()/60;
  const breaksConflict = (startHour < DOCTORA.breakEnd && endHour > DOCTORA.breakStart);
  if (breaksConflict) return false;
  return startHour >= DOCTORA.openHour && endHour <= DOCTORA.closeHour;
}

// check admin blocks table for overlap
function overlapsAdminBlock(startIso, endIso) {
  return new Promise((resolve, reject) => {
    db.all(`SELECT * FROM admin_blocks WHERE NOT (endIso <= ? OR startIso >= ?)`, [startIso, endIso], (err, rows) => {
      if (err) return reject(err);
      resolve(rows.length > 0);
    });
  });
}
// Helper para obtener el nombre del usuario (usamos tabla clients)
function getUserName(chatId) {
  return new Promise((resolve, reject) => {
    db.get(`SELECT clientName FROM clients WHERE chatId = ?`, [chatId], (err, row) => {
      if (err) return reject(err);
      resolve(row ? row.clientName : null);
    });
  });
}
// ---------- Helper: Transcribe Voice (Groq Whisper) ----------
async function transcribeVoice(fileId) {
  const tempPath = path.join(__dirname, `voice_${fileId}.ogg`);
  
  try {
    // 1. Obtener URL de descarga de Telegram
    const fileLink = await bot.getFileLink(fileId);
    
    // 2. Descargar el archivo
    const writer = fs.createWriteStream(tempPath);
    const response = await axios({
      url: fileLink,
      method: 'GET',
      responseType: 'stream'
    });
    
    response.data.pipe(writer);

    await new Promise((resolve, reject) => {
      writer.on('finish', resolve);
      writer.on('error', reject);
    });

    // 3. Enviar a Groq (Modelo Whisper)
    const transcription = await groq.audio.transcriptions.create({
      file: fs.createReadStream(tempPath),
      model: "whisper-large-v3", // Modelo muy preciso y rápido
      response_format: "json",
      language: "es", // Forzar español para mejor precisión
      temperature: 0.0
    });

    // 4. Limpieza (Borrar archivo temporal)
    fs.unlinkSync(tempPath);

    return transcription.text;

  } catch (error) {
    console.error("Error transcribiendo:", error);
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); // Limpieza en caso de error
    return null;
  }
}
// ---------- Availability check via Google Calendar for duration ----------
async function checkAvailability(startDayjs, duration) {
  const timeMin = startDayjs.toISOString();
  const timeMax = startDayjs.add(duration, 'minute').toISOString();

  const res = await calendar.events.list({
    calendarId: CALENDAR_ID,
    timeMin,
    timeMax,
    singleEvents: true,
  });

  const busy = (res.data.items || []).filter(it => {
    // ignore events that are admin blocks? we included them as events with extendedProperties.blocked
    return true;
  });

  return busy.length === 0;
}

// ---------- List appointments for chatId (from DB) ----------
function listAppointmentsForChat(chatId) {
  return new Promise((resolve, reject) => {
    db.all(`SELECT * FROM appointments WHERE chatId = ? AND status = 'CONFIRMED' AND datetime(endIso) >= datetime('now') ORDER BY datetime(startIso) ASC`, [chatId], (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

// ---------- Cancel appointment (DB + Google) ----------
async function cancelAppointmentById(appointmentId) {
  return new Promise((resolve, reject) => {
    db.get(`SELECT * FROM appointments WHERE id = ?`, [appointmentId], async (err, row) => {
      if (err) return reject(err);
      if (!row) return reject(new Error("Appointment not found"));
      try {
        if (row.eventId) {
          await calendar.events.delete({ calendarId: CALENDAR_ID, eventId: row.eventId });
        }
        db.run(`UPDATE appointments SET status='CANCELLED' WHERE id = ?`, [appointmentId], function(err2) {
          if (err2) return reject(err2);
          resolve(true);
        });
      } catch (e) {
        reject(e);
      }
    });
  });
}

// ---------- Suggest nearest available slots (simple) ----------
async function suggestNearbySlots(desiredStart, duration, count = 3) {
  // try +/- 30/60/90 minutes
  const deltas = [30, -30, 60, -60, 90, -90, 120];
  const suggestions = [];
  for (const minutes of deltas) {
    const candidate = desiredStart.add(minutes, 'minute');
    if (!withinWorkDay(candidate)) continue;
    if (!withinWorkHours(candidate, duration)) continue;
    const ok = await checkAvailability(candidate, duration);
    if (ok) {
      suggestions.push(candidate);
      if (suggestions.length >= count) break;
    }
  }
  return suggestions;
}

// ---------- Reminders worker (cron) ----------

// 1. Función que faltaba: Traer todas las citas futuras confirmadas
function listAllAppointments() {
  return new Promise((resolve, reject) => {
    // Seleccionamos citas confirmadas cuya fecha de inicio sea mayor a "ahora"
    db.all(
      `SELECT * FROM appointments WHERE status = 'CONFIRMED' AND datetime(startIso) > datetime('now')`,
      [],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      }
    );
  });
}

// 2. Función auxiliar: Verificar si ya se envió un recordatorio específico
function isReminderSent(appointmentId, kind) {
  return new Promise((resolve, reject) => {
    db.get(
      `SELECT id FROM reminders_sent WHERE appointmentId = ? AND kind = ?`,
      [appointmentId, kind],
      (err, row) => {
        if (err) return reject(err);
        resolve(!!row); // Devuelve true si existe, false si no
      }
    );
  });
}

// 3. Lógica principal del Cron (REPARADA)
async function sendDueReminders() {
  if (!REMINDERS_ENABLED) return;
  console.log("⏳ Verificando recordatorios...");

  try {
    const schedule = await listAllAppointments(); // Ahora esta función sí existe
    const now = dayjs();

    for (const appt of schedule) {
      const start = dayjs(appt.startIso);
      // Diferencia en horas (con decimales)
      const diffHours = start.diff(now, 'hour', true); 

      // --- RECORDATORIO 24 HORAS ---
      // Si falta entre 23.5 y 24.5 horas (aprox 1 día)
      if (diffHours >= 23.5 && diffHours <= 24.5) {
        const sent = await isReminderSent(appt.id, '24h');
        if (!sent) {
          const msg = `⏰ *Recordatorio 24h:*\nMañana tienes cita de *${appt.serviceLabel}* a las *${start.format("HH:mm")}*.`;
          
          // Usamos 'bot', no 'client'. Usamos 'appt.chatId', no 'appt.user'
          bot.sendMessage(appt.chatId, msg, { parse_mode: "Markdown" }).catch(e => console.error("Error enviando TG:", e));
          
          // Guardar que ya se envió
          db.run(`INSERT INTO reminders_sent (appointmentId, kind, sentAt) VALUES (?,?,?)`, [appt.id, '24h', new Date().toISOString()]);
        }
      }

      // --- RECORDATORIO 1 HORA ---
      // Si falta entre 0.9 y 1.1 horas (aprox 1 hora)
      if (diffHours >= 0.9 && diffHours <= 1.1) {
        const sent = await isReminderSent(appt.id, '1h');
        if (!sent) {
          const msg = `⏰ *Recordatorio 1h:*\nEn 1 hora es tu cita de *${appt.serviceLabel}*.`;
          
          bot.sendMessage(appt.chatId, msg, { parse_mode: "Markdown" }).catch(e => console.error("Error enviando TG:", e));
          
          db.run(`INSERT INTO reminders_sent (appointmentId, kind, sentAt) VALUES (?,?,?)`, [appt.id, '1h', new Date().toISOString()]);
        }
      }
    }
  } catch (error) {
    console.error("Error en el ciclo de recordatorios:", error);
  }
}

// Ejecutar cron cada minuto
if (REMINDERS_ENABLED) {
  cron.schedule('* * * * *', sendDueReminders);
}


// ---------- Bot flow: menu + handlers ----------

function sendMainMenu(chatId) {
  const keyboard = [
    ["📝 Reservar cita"],
    ["📄 Mis citas", "❌ Cancelar cita"],
    ["🔁 Reprogramar", "🦷 Analizar dientes"],
    ["ℹ️ Ayuda"]
  ];
  bot.sendMessage(chatId, `Hola 👋 soy SmartBooker — ${DOCTORA.name}\n¿Qué deseas hacer?`, { reply_markup: { keyboard, resize_keyboard: true }});
}

function sendCategories(chatId) {
  const kb = SERVICE_CATALOG.map(cat => [{ text: cat.category, callback_data: `cat_${cat.category}` }]);
  bot.sendMessage(chatId, "Elige una categoría:", { reply_markup: { inline_keyboard: kb }});
}

bot.on("message", async (msg) => {
    const chatId = String(msg.chat.id);
    const text = (msg.text || "").trim();
    const ui = ensureUI(chatId);

    // ===============================================
    // 1. REGISTRO INICIAL BÁSICO
    // ===============================================

    try {
        let clientInfo = await getClientInfo(chatId); 

        // Si el cliente NO EXISTE en la tabla clients, lo creamos de forma silenciosa.
        // Usamos el nombre de Telegram si está disponible, si no, "Paciente".
        if (!clientInfo) {
            const telegramName = msg.from.first_name || "Paciente";
            // Usamos updateClientName, que tiene lógica INSERT OR REPLACE
            await updateClientName(chatId, telegramName); 
            // NO se envía ningún mensaje de bienvenida/registro aquí.
        }
    } catch (e) {
        console.error("Error en el registro inicial del cliente:", e);
        // Si hay error en DB, solo lo reportamos y salimos del flujo.
        return bot.sendMessage(chatId, "❌ Error interno al acceder a la base de datos.");
    }
    
    // ===============================================
    // 2. COMANDOS BÁSICOS Y FLUJO
    // ===============================================
    // Si estamos en pasos especiales gestionados por otro handler, salimos.
    const stepHandledElsewhere = ["await_datetime", "reprog_wait_datetime", "admin_block_input", "admin_unblock_input", "reprog_confirm"];
    if (stepHandledElsewhere.includes(ui.step)) return;
    
    if (text === "/start") {
        ui.step = null;
        return sendMainMenu(chatId);
    }
    
    if (text === "ℹ️ Ayuda") {
        return bot.sendMessage(chatId, "📋 *Menú de opciones:*\n\n📝 Reservar cita - Agenda una nueva cita\n📄 Mis citas - Ver tus citas programadas\n❌ Cancelar cita - Cancela una cita existente\n🔁 Reprogramar - Cambia la fecha/hora de una cita\n🦷 Analizar dientes - Analiza el color y estado de tus dientes desde una foto\n\nPara admin: Panel vía botón (si eres admin).", { parse_mode: "Markdown" });
    }

    // Si el mensaje es uno de los botones principales del menú, manejamos el flujo
    if (text === "📝 Reservar cita") {
        ui.step = "select_category";
        return sendCategories(chatId);
    }
    if (text === "📄 Mis citas" || text === "❌ Cancelar cita" || text === "🔁 Reprogramar") {
        // La lógica de estos botones ya está dentro de handleUserMessage
        // Pero para evitar IA, los enviamos directo al manejador
        return handleUserMessage(chatId, text, ui); 
    }
    
    if (text === "🦷 Analizar dientes") {
        ui.step = "awaiting_photo";
        return bot.sendMessage(chatId, "📸 Por favor, envía una foto de tus dientes para analizar el color y estado.\n\n💡 *Consejos para mejores resultados:*\n• Buena iluminación\n• Enfoca bien los dientes\n• Evita sombras", { parse_mode: "Markdown" });
    }
    
    // ===============================================
    // 3. PASAR AL MANEJADOR DE FLUJO (AI y Formulario)
    // ===============================================
    
    // Esto maneja la IA, los estados del formulario (await_full_name/await_phone) y el resto de los comandos de texto.
    handleUserMessage(chatId, text, ui).catch(e => {
        console.error("handleUserMessage error:", e);
        bot.sendMessage(chatId, "Ocurrió un error. Intenta nuevamente.");
    });
});

async function handleUserMessage(chatId, text, ui) {

  // Pasos del formulario de datos del cliente
  if (ui.step === "await_full_name") {
    const fullName = text.trim();
    if (fullName.length < 5) {
      return bot.sendMessage(chatId, "Por favor, ingresa un nombre y apellido válidos.");
    }
    await updateClientName(chatId, fullName);
    ui.step = "await_phone";
    return bot.sendMessage(chatId, "¡Gracias! Ahora, por favor, envíame tu **número de teléfono** para contacto (ej: +57 300 123 4567).", { parse_mode: "Markdown" });
  }

  if (ui.step === "await_phone") {
    const phone = text.trim();
    if (phone.length < 7) {
      return bot.sendMessage(chatId, "Número de teléfono inválido. Por favor, revisa.");
    }
    await updateClientPhone(chatId, phone);
    return executeFinalBooking(chatId, ui); // completa reserva pendiente
  }

  // ================================
  // IA SOLO SE EJECUTA SI NO ESTAMOS
  // EN UN PASO DEL FLUJO LÓGICO
  // ================================
  if (!ui.step || ui.step === "") {

    const ai = await askAI(text);

    if (ai.respuesta) {
      await bot.sendMessage(chatId, ai.respuesta);
    }

    // ---- Reservar ----
    if (ai.intencion === "reservar") {
      ui.step = "select_category";
      return sendCategories(chatId);
    }

    // ---- Cancelar ----
    if (ai.intencion === "cancelar") {
      const events = await listAppointmentsForChat(chatId);

      if (events.length === 0)
        return bot.sendMessage(chatId, "No tienes citas para cancelar.");

      ui.step = "cancelSelect";
      ui.pending = events;

      const keyboards = events.map((e, i) => [
        { text: `${i + 1}. ${e.serviceLabel} — ${dayjs(e.startIso).format("DD/MM HH:mm")}`, callback_data: `cancel_${i}` }
      ]);

      return bot.sendMessage(chatId, "Selecciona la cita a cancelar:", {
        reply_markup: { inline_keyboard: keyboards }
      });
    }

    // ---- Ver citas ----
    if (ai.intencion === "ver_citas") {
      const events = await listAppointmentsForChat(chatId);

      if (events.length === 0)
        return bot.sendMessage(chatId, "📭 No tienes citas próximas.");

      let msg = "📅 *Tus próximas citas:*\n\n";
      events.forEach((e, i) => {
        msg += `${i + 1}. ${e.serviceLabel}\n   ${dayjs(e.startIso).format("DD/MM/YYYY HH:mm")}\n\n`;
      });

      return bot.sendMessage(chatId, msg, { parse_mode: "Markdown" });
    }
  }

  // ==========================================
  //  BOTONES PRINCIPALES (MENÚ)
  // ==========================================

  if (text === "📝 Reservar cita") {
    ui.step = "select_category";
    return sendCategories(chatId);
  }

  if (text === "📄 Mis citas") {
    const items = await listAppointmentsForChat(chatId);

    if (items.length === 0)
      return bot.sendMessage(chatId, "No tienes citas próximas.");

    let out = "📅 Tus próximas citas:\n\n";
    items.forEach((it, i) => {
      out += `${i+1}. ${it.serviceLabel} — ${dayjs(it.startIso).format("DD/MM/YYYY HH:mm")} (ID:${it.id})\n`;
    });

    return bot.sendMessage(chatId, out);
  }

  if (text === "❌ Cancelar cita") {
    const items = await listAppointmentsForChat(chatId);

    if (items.length === 0)
      return bot.sendMessage(chatId, "No tienes citas para cancelar.");

    ui.step = "cancelSelect";
    ui.pending = items;

    const kb = items.map((it, idx) => [
      { text: `${idx+1}. ${it.serviceLabel} ${dayjs(it.startIso).format("DD/MM HH:mm")}`, callback_data: `cancel_${idx}` }
    ]);

    return bot.sendMessage(chatId, "Selecciona la cita a cancelar:", {
      reply_markup: { inline_keyboard: kb }
    });
  }

  if (text === "🔁 Reprogramar") {
    const items = await listAppointmentsForChat(chatId);

    if (items.length === 0)
      return bot.sendMessage(chatId, "No tienes citas para reprogramar.");

    ui.step = "reprogSelect";
    ui.pending = items;

    const kb = items.map((it, idx) => [
      { text: `${idx+1}. ${it.serviceLabel} ${dayjs(it.startIso).format("DD/MM HH:mm")}`, callback_data: `reprog_${idx}` }
    ]);

    return bot.sendMessage(chatId, "Selecciona la cita a reprogramar:", {
      reply_markup: { inline_keyboard: kb }
    });
  }
  if (text === "🦷 Analizar dientes") {
    ui.step = "awaiting_photo";

    return bot.sendMessage(
      chatId,
      "📸 Perfecto. Por favor envíame una *foto clara de tus dientes* para poder analizarla.\n\n" +
      "Cuando la envíes, automáticamente realizaré el diagnóstico.",
      { parse_mode: "Markdown" }
    );
  }


  // ==========================================
  //  SI NO COINCIDE → MENÚ
  // ==========================================
}

// ---------- Voice Handler ----------
bot.on("voice", async (msg) => {
  const chatId = String(msg.chat.id);
  const ui = ensureUI(chatId);

  // Notificar al usuario que estamos escuchando
  await bot.sendChatAction(chatId, "typing");

  const fileId = msg.voice.file_id;
  
  // Transcribir
  const text = await transcribeVoice(fileId);

  if (!text) {
    return bot.sendMessage(chatId, "😓 No pude escuchar bien la nota de voz. Por favor intenta escribir o grabar de nuevo.");
  }

  // Feedback visual de lo que entendió el bot
  await bot.sendMessage(chatId, `🗣️ *Entendí:* "${text}"`, { parse_mode: "Markdown" });

  // Procesar el texto transcrito como si fuera un mensaje de texto normal
  try {
    await handleUserMessage(chatId, text, ui);
  } catch (e) {
    console.error("handleUserMessage voice error:", e);
    await bot.sendMessage(chatId, "Ocurrió un error procesando tu audio.");
  }
});

// ---------- Photo Handler (Análisis de Dientes) ----------
bot.on("photo", async (msg) => {
  const chatId = String(msg.chat.id);
  const ui = ensureUI(chatId);

  // Si el usuario está esperando enviar una foto para análisis
  if (ui.step === "awaiting_photo" || msg.caption === "analizar dientes" || msg.caption === "🦷") {

    await bot.sendChatAction(chatId, "typing");

    let imagePath;

    try {
      // Obtener foto de mayor resolución
      const photo = msg.photo[msg.photo.length - 1];
      const fileId = photo.file_id;

      // Mensaje de procesamiento
      const processingMsg = await bot.sendMessage(
        chatId,
        "🔍 Analizando imagen de tus dientes... Por favor espera."
      );

      // Descargar imagen
      imagePath = await descargarFotoTelegram(bot, fileId);

      // Clave Gemini
      const geminiApiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY;
      if (!geminiApiKey) {
        throw new Error("GEMINI_API_KEY no configurada en .env");
      }

      // Análisis con Gemini
      const analisis = await analizarDientes(imagePath, geminiApiKey);
      const resultadoFormateado = formatearResultadoAnalisis(analisis);

      // Guardar en el historial clínico
      await addHistoryEntry({
        chatId,
        imagePath,
        diagnosis: analisis?.diagnosis || JSON.stringify(analisis),
        serviceLabel: null,
        notes: "Análisis dental automático"
      });

      // Eliminar mensaje de “procesando”
      await bot.deleteMessage(chatId, processingMsg.message_id);

      // Enviar resultado al paciente
      await bot.sendMessage(chatId, resultadoFormateado, { parse_mode: "Markdown" });

      ui.step = null; // limpiar estado

    } catch (error) {
      console.error("Error procesando foto:", error);

      let mensajeError = "❌ Ocurrió un error al analizar la imagen.";
      if (error.message?.includes("API key")) {
        mensajeError += "\n\n⚠️ Falta configurar GEMINI_API_KEY en tu .env";
      } else {
        mensajeError += "\n\nAsegúrate de:\n• Buena iluminación\n• Foto enfocada\n• Dientes visibles";
      }

      await bot.sendMessage(chatId, mensajeError);
      ui.step = null;

    } finally {
      // Limpieza del archivo temporal
      try {
        if (imagePath && fs.existsSync(imagePath)) {
          fs.unlinkSync(imagePath);
        }
      } catch (cleanupError) {
        console.error("Error limpiando archivo temporal:", cleanupError);
      }
    }

  } else {
    // Si el usuario no pidió análisis
    await bot.sendMessage(
      chatId,
      "📸 Veo que enviaste una foto. Si quieres analizar tus dientes, usa el botón 🦷 Analizar dientes del menú principal."
    );
  }
});


// ---------- Callback handler (inline buttons) ----------
bot.on("callback_query", async (query) => {
  const chatId = String(query.message.chat.id);
  const data = query.data;
  const ui = ensureUI(chatId);

  // category selected
  if (data.startsWith("cat_")) {
    const catName = data.replace("cat_","");
    const cat = SERVICE_CATALOG.find(c => c.category === catName);
    if (!cat) return bot.sendMessage(chatId, "Categoría no encontrada.");
    const kb = cat.services.map(s => [{ text: `${s.label} (${s.duration}m)`, callback_data: `svc_${s.id}` }]);
    kb.push([{ text: "🔙 Volver", callback_data: "back_main" }]);
    ui.step = "select_service";
    return bot.sendMessage(chatId, `Servicios — ${catName}`, { reply_markup: { inline_keyboard: kb }});
  }

  // back main
  if (data === "back_main") { ui.step = null; return sendMainMenu(chatId); }

  // service selected
  if (data.startsWith("svc_")) {
    const svcId = data.replace("svc_","");
    const svc = findServiceById(svcId);
    if (!svc) return bot.sendMessage(chatId, "Servicio no encontrado.");
    ui.pending = { serviceId: svc.id, serviceLabel: svc.label, duration: svc.duration, date: null, costo: svc.costo };
    ui.step = "await_datetime";
    return bot.sendMessage(chatId, `Has elegido: *${svc.label}* (${svc.duration} min).\nIndica la fecha y hora (ej: 'Mañana 10am', '20/12/2025 09:00')`, { parse_mode: "Markdown" });
  }

  // confirm booking
 if (data === "confirm_yes") {
  if (!ui.pending || !ui.pending.date) return bot.sendMessage(chatId, "No hay cita pendiente.");

  // 1. Verificar si el cliente necesita completar el formulario
  const clientInfo = await getClientInfo(chatId);
  const isNewClient = !clientInfo || !clientInfo.clientName || !clientInfo.clientPhone;
  
  // Si no tiene nombre o teléfono (o no existe en clients)
  if (isNewClient) {
    // Si la tabla clients está vacía, iniciamos el formulario
    ui.step = "await_full_name";
    // Guardamos la cita pendiente en la DB 'clients' si no existe
    if (!clientInfo) await updateClientName(chatId, null); 
    return bot.sendMessage(chatId, "Para finalizar tu reserva, necesito tu **Nombre Completo** (ej: Juan Pérez).", { parse_mode: "Markdown" });
  }

  // 2. Si ya tenemos todos los datos, procedemos a la reserva final
  try {
    // Validación de solapamiento con bloques de admin
    const startIso = ui.pending.date.toISOString();
    const endIso = ui.pending.date.add(ui.pending.duration, 'minute').toISOString();
    const overlap = await overlapsAdminBlock(startIso, endIso);
    if (overlap) return bot.sendMessage(chatId, "Ese horario está bloqueado por administración.");

    // Ejecutar la reserva final usando la información guardada
    return executeFinalBooking(chatId, ui);

  } catch (e) {
    console.error("Error en confirm_yes (cliente existente):", e);
    return bot.sendMessage(chatId, "Ocurrió un error al verificar la disponibilidad.");
  }
 }

  if (data === "confirm_change") {
    ui.step = "await_datetime";
    ui.pending.date = null;
    return bot.sendMessage(chatId, "Indica la nueva fecha y hora.");
  }

  // cancel selection
  if (data.startsWith("cancel_")) {
    const idx = parseInt(data.replace("cancel_",""),10);
    const apList = ui.pending;
    const ap = apList && apList[idx];
    if (!ap) return bot.sendMessage(chatId, "Selección inválida.");
    // cancel by appointment.id
    try {
      await cancelAppointmentById(ap.id);
      bot.sendMessage(chatId, "✅ Cita cancelada correctamente.");
      ui.step = null; ui.pending = null;
      return;
    } catch (e) {
      return bot.sendMessage(chatId, `Error cancelando: ${e.message}`);
    }
  }

  // reprogram selection
  if (data && data.startsWith("reprog_")) {
    const idx = parseInt(data.replace("reprog_",""),10);
    const items = ui.pending;
    const ap = items && items[idx];
    if (!ap) return bot.sendMessage(chatId, "Selección inválida.");
    ui.step = "reprog_wait_datetime";
    ui.pending = { appointmentId: ap.id, oldStart: ap.startIso, serviceLabel: ap.serviceLabel, duration: ap.duration };
    return bot.sendMessage(chatId, `Has elegido reprogramar: ${ap.serviceLabel} — ${dayjs(ap.startIso).format("DD/MM/YYYY HH:mm")}\nIndica la nueva fecha y hora.`);
  }

  // admin block
  if (data === "admin_block") {
    if (String(chatId) !== String(ADMIN_CHAT_ID)) return bot.sendMessage(chatId, "Acceso denegado.");
    ui.step = "admin_block_input";
    return bot.sendMessage(chatId, "Envía: YYYY-MM-DD HH:MM duración(minutos) razón\nEj: 2025-12-20 14:00 60 Capacitación");
  }

  if (data === "admin_unblock") {
    if (String(chatId) !== String(ADMIN_CHAT_ID)) return bot.sendMessage(chatId, "Acceso denegado.");
    ui.step = "admin_unblock_input";
    return bot.sendMessage(chatId, "Envía el ID del evento a eliminar (ver en Google Calendar).");
  }
  // Reprogramar: Cancelar la operación
if (data === "reprog_execute_no") {
    ui.step = null;
    ui.pending = null;
    return bot.sendMessage(chatId, "❌ Reprogramación cancelada. Tu cita anterior permanece activa.");
}

// Reprogramar: Ejecutar el cambio
if (data === "reprog_execute_yes") {
    if (ui.step !== "reprog_confirm" || !ui.pending.newDate) {
        return bot.sendMessage(chatId, "Error: Estado de reprogramación perdido.");
    }
    
    const apId = ui.pending.appointmentId;
    const dt = ui.pending.newDate;

    // 1. Obtener los detalles de la cita antigua
    db.get(`SELECT * FROM appointments WHERE id = ?`, [apId], async (err, ap) => {
        if (err || !ap) return bot.sendMessage(chatId, "Cita original no encontrada.");
        
        try {
            // 2. Eliminar evento de Google Calendar (antiguo)
            if (ap.eventId) await calendar.events.delete({ calendarId: CALENDAR_ID, eventId: ap.eventId });
            
            // 3. Crear nueva cita (en DB y GCAL)
            const name = (await getUserName(chatId)) || ap.clientName;
            const created = await createAppointment(chatId, name, ap.serviceId, ap.serviceLabel, dt, ap.duration);
            
            // 4. Marcar la cita antigua como CANCELADA en la DB local
            db.run(`UPDATE appointments SET status='CANCELLED' WHERE id = ?`, [apId], (e) => {
                if (e) console.error("Error al marcar cita anterior como cancelada:", e);
            });
            
            const newWhen = dayjs(created.event.start.dateTime).format("DD/MM/YYYY HH:mm");
            bot.sendMessage(chatId, `✅ ¡Cita Reprogramada con éxito!\nNuevo horario: ${created.event.summary} — ${newWhen}`);
            
            ui.step = null;
            ui.pending = null;
            return;
        } catch (e) {
            console.error("Error al ejecutar reprogramación:", e);
            return bot.sendMessage(chatId, "❌ Error al reprogramar la cita. Es posible que el nuevo horario se haya ocupado en el último segundo. Intenta de nuevo.");
        }
    });
    return;
}

  // other callbacks ignored
  return;
});

// ---------- Additional message flows for datetime capture, reprogram, admin ----------
bot.on("message", async (msg) => {
  const chatId = String(msg.chat.id);
  const text = (msg.text || "").trim();
  const ui = ensureUI(chatId);

  // If waiting for datetime after choosing service
  if (ui.step === "await_datetime") {
    const dt = extractDateTime(text);
    if (!dt) return bot.sendMessage(chatId, "No entendí la fecha/hora. Ej: 'Mañana 10am' o '20/12/2025 09:00'.");

    // validate
    if (!withinWorkDay(dt)) return bot.sendMessage(chatId, "Ese día no está dentro de la agenda de la doctora.");
    if (!withinWorkHours(dt, ui.pending.duration)) return bot.sendMessage(chatId, `Horario fuera de jornada. Horario: ${DOCTORA.openHour}:00 - ${DOCTORA.closeHour}:00, pausa ${DOCTORA.breakStart}:00-${DOCTORA.breakEnd}:00.`);

    // check admin blocks
    const overlapBlock = await overlapsAdminBlock(dt.toISOString(), dt.add(ui.pending.duration, 'minute').toISOString());
    if (overlapBlock) return bot.sendMessage(chatId, "Ese horario está bloqueado por administración.");

    // check availability
    const ok = await checkAvailability(dt, ui.pending.duration);
    if (!ok) {
      const suggestions = await suggestNearbySlots(dt, ui.pending.duration, 3);
      let msg = "Lo siento, ese horario está ocupado. Horarios sugeridos:\n";
      suggestions.forEach(s => msg += `• ${s.format("DD/MM/YYYY HH:mm")}\n`);
      return bot.sendMessage(chatId, msg);
    }

    ui.pending.date = dt;
    ui.step = "confirm";
    const when = `${dt.format("dddd DD MMM YYYY")} ${dt.format("HH:mm")}`;
    const confirmKb = [[{ text: "✅ Confirmar", callback_data: "confirm_yes" }],[{ text: "🔁 Cambiar hora", callback_data: "confirm_change" }]];
    const info = `Vas a reservar:\nServicio: *${ui.pending.serviceLabel}*\nDuración: *${ui.pending.duration} minutos*\nPaciente: *${(await getUserName(chatId)) || 'Paciente'}*\n🗓 ${when}`;
    return bot.sendMessage(chatId, info, { parse_mode: "Markdown", reply_markup: { inline_keyboard: confirmKb }});
  }

// reprogram flow: user provided new datetime
if (ui.step === "reprog_wait_datetime") {
  const dt = extractDateTime(text);
  if (!dt) return bot.sendMessage(chatId, "No entendí la fecha/hora. Ej: 'Mañana 10am' o '20/12/2025 09:00'");
  
  const duration = ui.pending.duration;
  
  // 1. VALIDACIONES
  if (!withinWorkDay(dt) || !withinWorkHours(dt, duration)) return bot.sendMessage(chatId, "Horario inválido para la doctora.");
  
  const overlapBlock = await overlapsAdminBlock(dt.toISOString(), dt.add(duration, 'minute').toISOString());
  if (overlapBlock) return bot.sendMessage(chatId, "Ese horario está bloqueado por administración.");

  const ok = await checkAvailability(dt, duration);
  if (!ok) {
    const suggestions = await suggestNearbySlots(dt, duration, 3);
    let msg = "Lo siento, ese horario está ocupado. Horarios sugeridos:\n";
    suggestions.forEach(s => msg += `• ${s.format("DD/MM/YYYY HH:mm")}\n`);
    return bot.sendMessage(chatId, msg);
  }

  // 2. TRANSICIÓN A CONFIRMACIÓN
  ui.pending.newDate = dt; // Guardamos la nueva fecha en 'newDate'
  ui.step = "reprog_confirm"; // Nuevo paso de confirmación
  
  const oldWhen = dayjs(ui.pending.oldStart).format("DD/MM/YYYY HH:mm");
  const newWhen = `${dt.format("dddd DD MMM YYYY")} ${dt.format("HH:mm")}`;
  
  const confirmKb = [
    [{ text: "✅ Confirmar Reprogramación", callback_data: "reprog_execute_yes" }],
    [{ text: "❌ Cancelar Reprogramación", callback_data: "reprog_execute_no" }]
  ];
  
  const info = `Estás reprogramando:\n*Servicio:* ${ui.pending.serviceLabel}\n*Hora anterior:* ${oldWhen}\n*Nueva Hora:* ${newWhen}`;
  
  return bot.sendMessage(chatId, info, { parse_mode: "Markdown", reply_markup: { inline_keyboard: confirmKb }});
}

  // admin block input
  if (ui.step === "admin_block_input" && String(chatId) === String(ADMIN_CHAT_ID)) {
    const parts = text.trim().split(/\s+/); // Usa split para mayor flexibilidad
     if (parts.length < 4) {
        return bot.sendMessage(chatId, "Formato incorrecto. Ejemplo: '2025-12-20 14:00 60 Capacitación'");
      }

  const [datePart, timePart, durationStr, ...reasonArray] = parts;
    const reason = reasonArray.join(" ");
    const duration = parseInt(durationStr, 10);
    const dateTimeStr = `${datePart} ${timePart}`;

    const startDayjs = dayjs(dateTimeStr, "YYYY-MM-DD HH:mm");

    // Validación de datos
    if (!startDayjs.isValid() || isNaN(duration) || duration <= 0 || reason.length === 0) {
     return bot.sendMessage(chatId, "Datos inválidos (Fecha/Hora/Duración/Razón). Ejemplo: '2025-12-20 14:00 60 Capacitación'");
    }

    const endDayjs = startDayjs.add(duration, 'minute');
    const startIso = startDayjs.toISOString();
    const endIso = endDayjs.toISOString();

    try {
     // 1. Insertar en la tabla admin_blocks (Bloqueo interno)
     const dbResult = await new Promise((resolve, reject) => {
      db.run(
       `INSERT INTO admin_blocks (startIso, endIso, reason) VALUES (?,?,?)`,
       [startIso, endIso, reason],
       function(err) {
        if (err) return reject(err);
        resolve(this.lastID);
       }
      );
     });

     // 2. Crear evento en Google Calendar (Bloqueo visual externo)
     const eventBody = {
      summary: `BLOQUEO: ${reason}`,
      description: `Bloqueado por Administrador. ID interno: ${dbResult}`,
      start: { dateTime: startIso, timeZone: "America/Bogota" },
      end: { dateTime: endIso, timeZone: "America/Bogota" },
      colorId: '11', // Color rojo para bloques
      extendedProperties: { private: { blockedByAdminId: String(dbResult) } }
     };

     await calendar.events.insert({ calendarId: CALENDAR_ID, resource: eventBody });

     ui.step = null;
     return bot.sendMessage(
      chatId,
      `✅ Bloqueo administrativo creado.\n🗓 De: ${startDayjs.format("DD/MM HH:mm")} a ${endDayjs.format("DD/MM HH:mm")} (${duration} min)\nMotivo: ${reason}\nID de Bloqueo Interno: ${dbResult}`
     );

    } catch (e) {
     console.error("Admin block error:", e);
     return bot.sendMessage(chatId, "❌ Error al crear el bloqueo. Revisa logs.");
    }
   }
  // admin unblock input
// admin unblock input
  if (ui.step === "admin_unblock_input" && String(chatId) === String(ADMIN_CHAT_ID)) {
    const eventId = text.trim();
    try {
      await calendar.events.delete({ calendarId: CALENDAR_ID, eventId });
      
      ui.step = null;
      return bot.sendMessage(chatId, `✅ Evento (${eventId}) eliminado de Google Calendar. Si era un bloqueo administrativo interno, por favor usa el comando de listado para eliminar el registro de la DB interna.`);
    } catch (e) {
      return bot.sendMessage(chatId, `Error eliminando: ${e.message}`);
    }
  }
  

  // fallback - if none matched
  return;
});


// ---------- Utility: get user name ----------
function getUserName(chatId) {
  return new Promise((resolve) => {
    db.get(`SELECT name FROM users WHERE chatId = ?`, [chatId], (err,row) => {
      if (err || !row) return resolve(null);
      resolve(row.name);
    });
  });
}
async function askAI(text) {
    // Definición del prompt basado en la entrada de texto del usuario
    const prompt = `Analiza la siguiente entrada del usuario, que puede ser escrita o transcrita de voz. Tu tarea es identificar la INTENCIÓN ('reservar', 'cancelar', 'ver_citas', o 'conversar') y proveer una RESPUESTA adecuada.

    Instrucción CLAVE: Debes devolver ÚNICAMENTE un objeto JSON, sin ningún texto de introducción o explicación. Utiliza el formato: {"intencion": "...", "respuesta": "..."}

    Texto del usuario: "${text}"`;

    try {
        const chatCompletion = await groq.chat.completions.create({
            messages: [
                { role: "system", content: process.env.SYSTEM_PROMPT || "Eres un asistente de reservas. Analiza la petición y devuelve SIEMPRE un objeto JSON con las claves 'intencion' y 'respuesta'." },
                { role: "user", content: prompt },
            ],
            model: "llama-3.1-8b-instant",
            response_format: { type: "json_object" }, // <<--- CLAVE para forzar JSON
            temperature: 0.1,
        });

        // 1. Extraer la respuesta del modelo
        const jsonResponseText = chatCompletion.choices[0]?.message?.content?.trim();

        let aiResult;
        
        // 2. Proteger JSON.parse con try...catch
        try {
            // Intentamos parsear la respuesta
            aiResult = JSON.parse(jsonResponseText);
        } catch (e) {
            // Si el parseo falla (porque Groq devolvió solo texto, como "No hay men..."),
            // evitamos que el bot se caiga y devolvemos un JSON de fallback seguro.
            console.error("⚠️ Error de sintaxis en JSON de IA (Respuesta cruda:):", jsonResponseText);
            
            return { 
                intencion: "conversar", 
                respuesta: "Lo siento, tuve un error de procesamiento. ¿Puedes repetirlo o usar el menú principal para reservar?" 
            };
        }

        return aiResult;

    } catch (e) {
        // Fallback si la API de Groq o la conexión fallan
        console.error("❌ Error general al contactar la IA:", e);
        return { 
            intencion: "conversar", 
            respuesta: "Hubo un error interno al contactar al asistente. Por favor, intenta de nuevo." 
        };
    }
}


// ---------- Start bot ----------
console.log("🤖 SmartBooker Telegram Bot corriendo...");
