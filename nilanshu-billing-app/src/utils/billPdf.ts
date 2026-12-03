import { toPng } from 'html-to-image';
import { jsPDF } from 'jspdf';

function preparePrintableClone(source: HTMLElement): { wrapper: HTMLDivElement; clone: HTMLElement } {
  const wrapper = document.createElement('div');
  wrapper.style.position = 'fixed';
  wrapper.style.left = '-99999px';
  wrapper.style.top = '0';
  wrapper.style.width = `${source.offsetWidth || 794}px`;
  wrapper.style.backgroundColor = '#ffffff';
  wrapper.style.color = '#000000';
  wrapper.style.zIndex = '-1';
  // Force light-mode theme CSS variables on the offscreen wrapper
  wrapper.style.setProperty('--background', '0 0% 100%');
  wrapper.style.setProperty('--foreground', '222.2 84% 4.9%');
  wrapper.style.setProperty('--card', '0 0% 100%');
  wrapper.style.setProperty('--card-foreground', '222.2 84% 4.9%');
  wrapper.style.setProperty('--muted', '210 40% 96.1%');
  wrapper.style.setProperty('--muted-foreground', '215.4 16.3% 46.9%');
  wrapper.style.setProperty('--border', '214.3 31.8% 80%');

  const clone = source.cloneNode(true) as HTMLElement;
  clone.style.backgroundColor = '#ffffff';
  clone.style.color = '#000000';
  clone.style.boxShadow = 'none';
  clone.style.margin = '0';

  // Copy live values of inputs and textareas before mutating DOM structure
  const origInputs = Array.from(source.querySelectorAll('input'));
  const cloneInputs = Array.from(clone.querySelectorAll('input'));
  const origTextareas = Array.from(source.querySelectorAll('textarea'));
  const cloneTextareas = Array.from(clone.querySelectorAll('textarea'));

  cloneInputs.forEach((cloneInput, idx) => {
    const orig = origInputs[idx];
    const val = orig ? orig.value : cloneInput.value;
    if (cloneInput.classList.contains('print:hidden')) {
      cloneInput.remove();
      return;
    }
    const span = document.createElement('span');
    span.className = cloneInput.className
      .replace(/outline-none|bg-transparent|cursor-pointer|cursor-text/g, '')
      .trim();
    span.style.display = 'inline-block';
    span.style.whiteSpace = 'pre-wrap';
    span.style.color = '#000000';
    span.style.background = 'transparent';
    span.style.border = 'none';
    span.textContent = val || '';
    cloneInput.replaceWith(span);
  });

  cloneTextareas.forEach((cloneArea, idx) => {
    const orig = origTextareas[idx];
    const val = orig ? orig.value : cloneArea.value;
    if (cloneArea.classList.contains('print:hidden')) {
      cloneArea.remove();
      return;
    }
    const div = document.createElement('div');
    div.className = cloneArea.className.replace(/resize-none|outline-none|bg-transparent/g, '').trim();
    div.style.whiteSpace = 'pre-wrap';
    div.style.wordBreak = 'break-word';
    div.style.color = '#000000';
    div.style.background = 'transparent';
    div.textContent = val || '';
    cloneArea.replaceWith(div);
  });

  // Remove screen-only elements and reveal print-only blocks
  clone.querySelectorAll('.no-print, .print\\:hidden').forEach(el => el.remove());
  clone.querySelectorAll('.hidden.print\\:block').forEach(el => {
    el.classList.remove('hidden');
    (el as HTMLElement).style.display = 'block';
  });
  clone.querySelectorAll('.hidden.print\\:inline').forEach(el => {
    el.classList.remove('hidden');
    (el as HTMLElement).style.display = 'inline';
  });

  wrapper.appendChild(clone);
  document.body.appendChild(wrapper);
  return { wrapper, clone };
}

export async function generateElementPdfBase64(element: HTMLElement): Promise<string> {
  const { wrapper, clone } = preparePrintableClone(element);

  try {
    const imgs = Array.from(clone.querySelectorAll('img'));
    await Promise.all(
      imgs.map(img =>
        img.complete
          ? Promise.resolve()
          : new Promise<void>(resolve => {
              img.onload = () => resolve();
              img.onerror = () => resolve();
            })
      )
    );

    const dataUrl = await toPng(clone, {
      pixelRatio: 2,
      backgroundColor: '#ffffff',
      cacheBust: true,
    });

    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = reject;
      img.src = dataUrl;
    });

    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const margin = 4;
    const maxW = pageW - margin * 2;
    const maxH = pageH - margin * 2;

    const imgRatio = img.width / img.height;
    let renderW = maxW;
    let renderH = renderW / imgRatio;
    if (renderH > maxH) {
      renderH = maxH;
      renderW = renderH * imgRatio;
    }

    const offsetX = (pageW - renderW) / 2;
    pdf.addImage(dataUrl, 'PNG', offsetX, margin, renderW, renderH, undefined, 'FAST');

    const dataUri = pdf.output('datauristring');
    return dataUri.split(',')[1];
  } finally {
    wrapper.remove();
  }
}

export interface SendWhatsAppBillParams {
  element: HTMLElement;
  phone: string;
  billType: 'credit' | 'return' | 'cash' | 'quick' | 'receipt' | 'transport';
  billNo: string;
  buyerName?: string;
  amount?: number | string;
  filename?: string;
}

export async function sendBillWhatsApp({
  element,
  phone,
  billType,
  billNo,
  buyerName,
  amount,
  filename,
}: SendWhatsAppBillParams): Promise<{ mediaUrl: string; fast2sms: any }> {
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);
  if (cleanPhone.length !== 10) {
    throw new Error('Invalid phone number format. Please enter a 10-digit mobile number.');
  }

  const pdfBase64 = await generateElementPdfBase64(element);
  const safeBillNo = (billNo || 'bill').replace(/[^a-zA-Z0-9_-]/g, '_');
  const docName = filename || `${billType.toUpperCase()}_${safeBillNo}.pdf`;

  const baseUrl = import.meta.env.VITE_API_URL || 'http://72.61.231.155:5004/api';
  const response = await fetch(`${baseUrl}/sms/whatsapp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      phone: cleanPhone,
      billType,
      billNo,
      buyerName,
      amount,
      pdfBase64,
      filename: docName,
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const serverMsg = data.details?.message || data.error || 'Failed to send WhatsApp message';
    throw new Error(serverMsg);
  }

  return data;
}
