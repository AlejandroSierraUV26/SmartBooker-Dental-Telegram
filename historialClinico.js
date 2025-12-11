// historialClinico.js
// Módulo para gestionar historial clínico de pacientes en SmartBooker
// Se integra con SQLite y se importa desde index.js

const sqlite3 = require("sqlite3").verbose();
const path = require("path");
const fs = require("fs");

// Ruta de la base de datos existente
const DBFILE = path.join(__dirname, "smartbooker.db");
const db = new sqlite3.Database(DBFILE);

// Crear tabla de historial si no existe
// Cada entrada corresponde a: foto, diagnóstico, servicio, nota, timestamp.
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS clinical_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chatId TEXT NOT NULL,
    imagePath TEXT,
    diagnosis TEXT,
    serviceLabel TEXT,
    notes TEXT,
    createdAt TEXT DEFAULT (datetime('now'))
  );`);
});

// Guardar una entrada de historial clínico
function addHistoryEntry({ chatId, imagePath = null, diagnosis = null, serviceLabel = null, notes = null }) {
  return new Promise((resolve, reject) => {
    db.run(
      `INSERT INTO clinical_history (chatId, imagePath, diagnosis, serviceLabel, notes)
       VALUES (?, ?, ?, ?, ?)`,
      [chatId, imagePath, diagnosis, serviceLabel, notes],
      function (err) {
        if (err) return reject(err);
        resolve(this.lastID);
      }
    );
  });
}

// Obtener historial de un paciente
function getHistoryByChatId(chatId) {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT * FROM clinical_history
       WHERE chatId = ?
       ORDER BY datetime(createdAt) DESC`,
      [chatId],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows);
      }
    );
  });
}

// Formatear historial para enviarlo por Telegram
function formatHistoryForTelegram(history) {
  if (!history || history.length === 0) {
    return "📭 *No hay historial clínico registrado para este paciente.*";
  }

  let out = "🦷 *Historial Clínico del Paciente:*\n\n";
  history.forEach((h, index) => {
    out += `*${index + 1}. Fecha:* ${h.createdAt}\n`;
    if (h.serviceLabel) out += `• *Servicio:* ${h.serviceLabel}\n`;
    if (h.diagnosis) out += `• *Diagnóstico:* ${h.diagnosis}\n`;
    if (h.notes) out += `• *Notas:* ${h.notes}\n`;
    if (h.imagePath) out += `• *Foto:* (se enviará aparte)\n`;
    out += "\n";
  });

  return out;
}

module.exports = {
  addHistoryEntry,
  getHistoryByChatId,
  formatHistoryForTelegram,
};