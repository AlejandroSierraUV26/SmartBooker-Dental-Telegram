// server.js
// Panel web sencillo con Express para listar pacientes y citas

const express = require('express');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const app = express();
const PORT = 3000;

// Base de datos existente
const db = new sqlite3.Database(path.join(__dirname, 'smartbooker.db'));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.redirect('/pacientes');
});

// Listar todos los pacientes
app.get('/pacientes', (req, res) => {
  db.all(`SELECT DISTINCT chatId, clientName, clientPhone FROM clients ORDER BY clientName ASC`, [], (err, rows) => {
    if (err) return res.send('Error DB');
    res.render('pacientes', { pacientes: rows });
  });
});

// Citas de un paciente específico
app.get('/pacientes/:chatId/citas', (req, res) => {
  const chatId = req.params.chatId;
  db.all(
    `SELECT serviceLabel, startIso, endIso
     FROM appointments
     WHERE chatId = ?
     ORDER BY datetime(startIso) DESC`,
    [chatId],
    (err, rows) => {
      if (err) return res.send('Error DB');
      res.render('citas', { citas: rows, chatId });
    }
  );
});

app.listen(PORT, () => console.log(`Panel Web funcionando en http://localhost:${PORT}`));