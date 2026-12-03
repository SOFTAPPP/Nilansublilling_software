"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const router = (0, express_1.Router)();
const DEFAULT_FAST2SMS_KEY = 'NqjXPDsnrrUNzyEHbYXzinP5WEk2grbboMAFHVoAHoRg0rolIulatMOL6o2i8xuuopyG6rY6mmD4i31T';
const PDF_DIR = path_1.default.join(__dirname, '../../generated_pdfs');
const PDF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
function getFast2SmsKey() {
    return process.env.FAST2SMS_API_KEY || DEFAULT_FAST2SMS_KEY;
}
function getLogFile() {
    return path_1.default.join(__dirname, '../../../sms_logs.txt');
}
function appendLog(line) {
    try {
        fs_1.default.appendFileSync(getLogFile(), `${line}\n`, 'utf8');
    }
    catch {
        // Non-fatal if log dir is read-only
    }
}
function ensurePdfDir() {
    if (!fs_1.default.existsSync(PDF_DIR)) {
        fs_1.default.mkdirSync(PDF_DIR, { recursive: true });
    }
}
function cleanupOldPdfs() {
    try {
        ensurePdfDir();
        const now = Date.now();
        for (const file of fs_1.default.readdirSync(PDF_DIR)) {
            const fullPath = path_1.default.join(PDF_DIR, file);
            const stat = fs_1.default.statSync(fullPath);
            if (stat.isFile() && now - stat.mtimeMs > PDF_MAX_AGE_MS) {
                fs_1.default.unlinkSync(fullPath);
            }
        }
    }
    catch {
        // Ignore cleanup errors
    }
}
function sanitizeFilename(name) {
    const cleaned = name.replace(/[^a-zA-Z0-9._-]/g, '_');
    return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}
function resolveWhatsAppMessageId(billType, explicitId) {
    if (explicitId && explicitId.trim())
        return explicitId.trim();
    const type = (billType || '').toLowerCase();
    if ((type === 'credit' || type === 'return') && process.env.FAST2SMS_WA_CREDIT_MESSAGE_ID) {
        return process.env.FAST2SMS_WA_CREDIT_MESSAGE_ID.trim();
    }
    if ((type === 'cash' || type === 'quick') && process.env.FAST2SMS_WA_CASH_MESSAGE_ID) {
        return process.env.FAST2SMS_WA_CASH_MESSAGE_ID.trim();
    }
    if (type === 'receipt' && process.env.FAST2SMS_WA_RECEIPT_MESSAGE_ID) {
        return process.env.FAST2SMS_WA_RECEIPT_MESSAGE_ID.trim();
    }
    if (type === 'transport' && process.env.FAST2SMS_WA_TRANSPORT_MESSAGE_ID) {
        return process.env.FAST2SMS_WA_TRANSPORT_MESSAGE_ID.trim();
    }
    if (type === 'cash' || type === 'quick') {
        return (process.env.FAST2SMS_WA_MESSAGE_ID || '49863').trim();
    }
    return (process.env.FAST2SMS_WA_MESSAGE_ID || '49861').trim();
}
// Send SMS
router.post('/send', async (req, res) => {
    const { phone, message } = req.body;
    if (!phone || !message) {
        res.status(400).json({ error: 'Phone and message are required' });
        return;
    }
    const cleanPhone = String(phone).replace(/\D/g, '').slice(-10);
    if (cleanPhone.length !== 10) {
        res.status(400).json({ error: 'Valid 10-digit phone number is required' });
        return;
    }
    const logLine = `[${new Date().toISOString()}] SMS To: ${cleanPhone} | Message: ${message}`;
    try {
        const response = await globalThis.fetch('https://www.fast2sms.com/dev/bulkV2', {
            method: 'POST',
            headers: {
                authorization: getFast2SmsKey(),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                route: 'q',
                message,
                language: 'english',
                flash: 0,
                numbers: cleanPhone,
            }),
        });
        const data = await response.json();
        console.log('[FAST2SMS RESPONSE]', data);
        appendLog(`${logLine} | RESPONSE: ${JSON.stringify(data)}`);
        if (data.return) {
            res.json({ success: true, message: 'SMS sent successfully', fast2sms: data });
        }
        else {
            res.status(500).json({ error: data.message || 'Fast2SMS rejected request', details: data });
        }
    }
    catch (err) {
        console.error('Fast2SMS Error', err);
        appendLog(`${logLine} | ERROR: ${err.message}`);
        res.status(500).json({ error: 'Failed to send SMS', details: err.message });
    }
});
// Serve generated bill PDFs publicly (used as media_url for Fast2SMS WhatsApp)
router.get('/pdf/:filename', (req, res) => {
    const safeName = path_1.default.basename(req.params.filename || '');
    if (!safeName || !safeName.toLowerCase().endsWith('.pdf')) {
        res.status(400).json({ error: 'Invalid PDF filename' });
        return;
    }
    const filePath = path_1.default.join(PDF_DIR, safeName);
    if (!fs_1.default.existsSync(filePath)) {
        res.status(404).json({ error: 'PDF not found or expired' });
        return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
    res.sendFile(filePath);
});
// Check WhatsApp configuration status
router.get('/whatsapp/status', (req, res) => {
    const baseUrl = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    res.json({
        hasApiKey: Boolean(getFast2SmsKey()),
        hasDefaultTemplate: Boolean(resolveWhatsAppMessageId()),
        hasCreditTemplate: Boolean(resolveWhatsAppMessageId('credit')),
        hasCashTemplate: Boolean(resolveWhatsAppMessageId('cash')),
        hasReceiptTemplate: Boolean(resolveWhatsAppMessageId('receipt')),
        hasTransportTemplate: Boolean(resolveWhatsAppMessageId('transport')),
        hasHttpsPublicUrl: baseUrl.startsWith('https://'),
        publicBaseUrl: baseUrl,
    });
});
// Send WhatsApp template message with attached Bill PDF
router.post('/whatsapp', async (req, res) => {
    const { phone, billType, billNo, pdfBase64, filename, messageId, variablesValues } = req.body;
    if (!phone) {
        res.status(400).json({ error: 'Phone number is required' });
        return;
    }
    const cleanPhone = String(phone).replace(/\D/g, '').slice(-10);
    if (cleanPhone.length !== 10) {
        res.status(400).json({ error: 'Valid 10-digit phone number is required' });
        return;
    }
    let mediaUrl = '';
    let documentFilename = '';
    try {
        if (pdfBase64) {
            cleanupOldPdfs();
            ensurePdfDir();
            const base64Clean = String(pdfBase64).replace(/^data:application\/pdf;base64,/, '');
            const pdfBuffer = Buffer.from(base64Clean, 'base64');
            const rawName = filename || `${billType || 'Bill'}-${billNo || Date.now()}.pdf`;
            documentFilename = sanitizeFilename(rawName);
            const token = crypto_1.default.randomBytes(6).toString('hex');
            const storedFilename = `${token}-${documentFilename}`;
            fs_1.default.writeFileSync(path_1.default.join(PDF_DIR, storedFilename), pdfBuffer);
            const publicBase = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
            mediaUrl = `${publicBase}/api/sms/pdf/${storedFilename}`;
        }
        const resolvedTemplateId = resolveWhatsAppMessageId(billType, messageId);
        if (!resolvedTemplateId) {
            res.status(400).json({
                error: 'WhatsApp Document template ID is not configured yet. Create an approved Document-header template in Fast2SMS and set FAST2SMS_WA_MESSAGE_ID in backend/.env.',
                mediaUrl,
                pdfSaved: Boolean(mediaUrl),
            });
            return;
        }
        const params = new URLSearchParams({
            message_id: resolvedTemplateId,
            numbers: cleanPhone,
        });
        if (process.env.FAST2SMS_WA_PHONE_NUMBER_ID) {
            params.set('phone_number_id', process.env.FAST2SMS_WA_PHONE_NUMBER_ID.trim());
        }
        if (variablesValues !== undefined && variablesValues !== null && String(variablesValues).trim() !== '') {
            params.set('variables_values', String(variablesValues).trim());
        }
        if (mediaUrl) {
            params.set('media_url', mediaUrl);
            if (documentFilename) {
                params.set('document_filename', documentFilename);
            }
        }
        const url = `https://www.fast2sms.com/dev/whatsapp?${params.toString()}`;
        const logLine = `[${new Date().toISOString()}] WHATSAPP To: ${cleanPhone} | Template: ${resolvedTemplateId} | PDF: ${mediaUrl}`;
        const response = await globalThis.fetch(url, {
            method: 'GET',
            headers: {
                authorization: getFast2SmsKey(),
            },
        });
        const rawText = await response.text();
        let data;
        try {
            data = JSON.parse(rawText);
        }
        catch {
            data = { raw: rawText };
        }
        console.log('[FAST2SMS WHATSAPP RESPONSE]', data);
        appendLog(`${logLine} | RESPONSE: ${JSON.stringify(data)}`);
        if (response.ok && data.return !== false && !data.error) {
            res.json({
                success: true,
                message: 'WhatsApp message & PDF sent successfully',
                mediaUrl,
                fast2sms: data,
            });
        }
        else {
            const hint = mediaUrl && !mediaUrl.startsWith('https://')
                ? ' (Note: Fast2SMS/Meta requires an HTTPS media_url. Set PUBLIC_BASE_URL=https://... in backend/.env.)'
                : '';
            res.status(400).json({
                error: `${data.message || data.error || 'Fast2SMS WhatsApp rejected request'}${hint}`,
                mediaUrl,
                details: data,
            });
        }
    }
    catch (err) {
        console.error('Fast2SMS WhatsApp Error', err);
        appendLog(`[${new Date().toISOString()}] WHATSAPP To: ${cleanPhone} | ERROR: ${err.message}`);
        res.status(500).json({ error: 'Failed to send WhatsApp message', mediaUrl, details: err.message });
    }
});
exports.default = router;
