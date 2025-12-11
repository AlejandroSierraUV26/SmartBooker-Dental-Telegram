/**
 * analizador_imagenes.js - Módulo para análisis de imágenes dentales
 * Usando Google Gemini 1.5 Flash (visión + JSON)
 */

const { GoogleGenerativeAI } = require("@google/generative-ai");
const axios = require("axios");
const fs = require("fs");
const path = require("path");

/**
 * Analiza una imagen de dientes usando Gemini
 * @param {string} imagePath - Ruta local de la imagen
 * @param {string} apiKey - API Key de Gemini
 * @returns {Promise<Object>}
 */
async function listarModelos(apiKey) {
  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const models = await genAI.listModels();
    return models;
  } catch (error) {
    console.error("Error al listar modelos:", error);
    throw error;
  }
}
async function analizarDientes(imagePath, apiKey) {
  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: "gemini-1.5-flash",
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
      },
    });

    // Leer imagen y convertir a base64
    const imageBuffer = fs.readFileSync(imagePath);
    const base64 = imageBuffer.toString("base64");

    const ext = path.extname(imagePath).toLowerCase();
    let mimeType = "image/jpeg";
    if (ext === ".png") mimeType = "image/png";
    else if (ext === ".webp") mimeType = "image/webp";

    const prompt = `
Eres un asistente dental experto. Analiza la siguiente imagen de dientes y responde ÚNICAMENTE en formato JSON, con estas claves:

{
  "color": "muy blanco | blanco | amarillento | amarillo | marrón",
  "nivel_blanco": número del 1 al 10,
  "observaciones": "texto breve",
  "recomendaciones": ["lista", "de", "recomendaciones"]
}
`;

    const result = await model.generateContent([
      { text: prompt },
      {
        inlineData: {
          data: base64,
          mimeType,
        },
      },
    ]);

    // Gemini ya devuelve JSON, pero lo parseamos por seguridad
    const text = result.response.text();
    return JSON.parse(text);

  } catch (error) {
    console.error("Error en análisis de dientes (Gemini):", error);

    return {
      color: "No determinado",
      nivel_blanco: 5,
      observaciones: "No se pudo analizar la imagen.",
      recomendaciones: [
        "Intenta tomar la foto con mejor iluminación.",
        "Asegúrate de que los dientes ocupen la mayor parte de la imagen."
      ]
    };
  }
}

/**
 * Descarga una foto de Telegram y la guarda temporalmente
 */
async function descargarFotoTelegram(bot, fileId) {
  const tempPath = path.join(__dirname, `temp_photo_${fileId}.jpg`);

  try {
    const fileLink = await bot.getFileLink(fileId);

    const writer = fs.createWriteStream(tempPath);
    const response = await axios({
      url: fileLink,
      method: "GET",
      responseType: "stream",
    });

    response.data.pipe(writer);

    await new Promise((resolve, reject) => {
      writer.on("finish", resolve);
      writer.on("error", reject);
    });

    return tempPath;

  } catch (error) {
    console.error("Error descargando foto:", error);
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    throw error;
  }
}

/**
 * Formatea el resultado en un mensaje de Telegram
 */
function formatearResultadoAnalisis(analisis) {
  const emojiColor = {
    "muy blanco": "⚪",
    blanco: "🦷",
    amarillento: "🟡",
    amarillo: "🟨",
    marrón: "🟤",
  };

  const colorEmoji = emojiColor[analisis.color?.toLowerCase()] || "🦷";
  const nivel = analisis.nivel_blanco || 5;

  const barras =
    "█".repeat(Math.floor(nivel / 2)) + "░".repeat(5 - Math.floor(nivel / 2));

  let mensaje = `🦷 *Análisis de Dientes*\n\n`;
  mensaje += `${colorEmoji} *Color:* ${analisis.color || "No determinado"}\n`;
  mensaje += `📊 *Nivel de blancura:* ${nivel}/10\n`;
  mensaje += `   ${barras}\n\n`;

  if (analisis.observaciones) {
    mensaje += `📝 *Observaciones:*\n${analisis.observaciones}\n\n`;
  }

  if (analisis.recomendaciones?.length > 0) {
    mensaje += `💡 *Recomendaciones:*\n`;
    analisis.recomendaciones.forEach((rec, i) => {
      mensaje += `${i + 1}. ${rec}\n`;
    });
  }

  return mensaje;
}

module.exports = {
  analizarDientes,
  descargarFotoTelegram,
  formatearResultadoAnalisis,
  
};
