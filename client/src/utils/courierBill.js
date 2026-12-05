// Shared existing Special Bill template. Keep admin and Save Agent layouts identical.
  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function selectedLookupName(collection, id, fallback = '-') {
    if (!id) return fallback;
    return collection.find((item) => Number(item.id) === Number(id))?.name || fallback;
  }

  function orderPrintPageSize(size) {
    const normalized = String(size || 'A4').toUpperCase();
    if (normalized === 'A5') return 'A5 portrait';
    if (normalized === 'A6') return '105mm 148mm';
    if (normalized === '80MM') return '80mm auto';
    if (normalized === '4X6') return '4in 6in';
    return 'A4 portrait';
  }

  function code128BarcodeSvg(value) {
    const patterns = [
      '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
      '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
      '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
      '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
      '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
      '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
      '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
      '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
      '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
      '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
      '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
    ];
    const raw = String(value || '').trim() || 'NDS';
    const safeValue = raw.replace(/[^\x20-\x7F]/g, '').slice(0, 48) || 'NDS';
    const codes = [104, ...safeValue.split('').map((char) => char.charCodeAt(0) - 32)];
    let checksum = 104;
    for (let index = 1; index < codes.length; index += 1) checksum += codes[index] * index;
    codes.push(checksum % 103, 106);

    const moduleWidth = 2;
    const barHeight = 68;
    const quiet = 18;
    let x = quiet;
    const rects = [];
    codes.forEach((code) => {
      const pattern = patterns[code];
      for (let i = 0; i < pattern.length; i += 1) {
        const width = Number(pattern[i]) * moduleWidth;
        if (i % 2 === 0) rects.push(`<rect x="${x}" y="0" width="${width}" height="${barHeight}" fill="#000"/>`);
        x += width;
      }
    });
    const svgWidth = x + quiet;
    return `
      <svg class="barcode" viewBox="0 0 ${svgWidth} 92" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Code 128 barcode ${escapeHtml(safeValue)}">
        <rect width="${svgWidth}" height="92" fill="#fff"/>
        ${rects.join('')}
        <text x="${svgWidth / 2}" y="88" text-anchor="middle" font-family="Arial, sans-serif" font-size="15" font-weight="700">${escapeHtml(safeValue)}</text>
      </svg>
    `;
  }

  export function orderPrintHtml({ form, lookups, editingOrder, orderPrintSize = 'A4', generatedAt = null }) {
    const productName = form.product_name?.trim() || selectedLookupName(lookups.products, form.product_id, 'Custom product');
    const courierName = selectedLookupName(lookups.couriers, form.courier_service_id, 'Not selected');
    const printSize = orderPrintPageSize(orderPrintSize);
    const isReceipt = orderPrintSize === '80MM';
    const isA6 = orderPrintSize === 'A6';
    const waybillId = (form.tracking_number || editingOrder?.order_number || 'NDS-LABEL').trim();
    const totalAmount = Number(form.total_amount || 0);
    const advanceAmount = Number(form.advance_amount || 0);
    const codAmount = Math.max(totalAmount - advanceAmount, 0);
    const pickupPhone = '0779736393';
    const pickupAddress = 'New bus stand, Galgamuwa';
    const recipientContact = form.recipient_contact_number?.trim() || form.customer_phone || '-';
    const parcelWeight = form.parcel_weight?.trim() || '1kg';
    const barcodeSvg = code128BarcodeSvg(waybillId);

    return `<!doctype html>
      <html>
        <head>
          <title>Special Bill ${escapeHtml(waybillId)}</title>
          <style>
            @page { size: ${printSize}; margin: ${isA6 ? '5mm' : isReceipt ? '4mm' : '10mm'}; }
            * { box-sizing: border-box; }
            body {
              margin: 0;
              font-family: Georgia, 'Times New Roman', serif;
              color: #111;
              background: #fff;
              font-size: ${isReceipt ? '12px' : '17px'};
            }
            .sheet {
              width: ${isReceipt ? '72mm' : '148mm'};
              max-width: 100%;
              border: 1px solid #888;
              margin: 0 auto;
              background: #fff;
            }
            .header {
              display: flex;
              align-items: center;
              justify-content: space-between;
              gap: 12px;
              border-bottom: 1px solid #aaa;
              padding: ${isReceipt ? '8px' : '12px'} ${isReceipt ? '8px' : '16px'};
            }
            .brand { display: flex; align-items: center; gap: 10px; }
            .logo { width: ${isReceipt ? '64px' : '130px'}; height: auto; object-fit: contain; }
            .waybill { min-width: ${isReceipt ? '0' : '190px'}; font-size: ${isReceipt ? '14px' : '20px'}; font-weight: 700; line-height: 1.25; }
            .section {
              border-bottom: 1px solid #aaa;
              padding: ${isReceipt ? '10px 8px' : '18px 28px'};
              break-inside: avoid;
            }
            .section h2 {
              margin: 0 0 ${isReceipt ? '8px' : '16px'};
              font-size: ${isReceipt ? '16px' : '22px'};
            }
            .line {
              margin: 2px 0;
              font-size: ${isReceipt ? '14px' : '21px'};
              line-height: 1.12;
              overflow-wrap: anywhere;
            }
            .strong { font-weight: 700; }
            .cod {
              padding: ${isReceipt ? '12px 8px 8px' : '24px 28px 12px'};
              text-align: center;
              font-size: ${isReceipt ? '18px' : '23px'};
              font-weight: 800;
              letter-spacing: 0;
            }
            .barcode-wrap {
              display: flex;
              justify-content: center;
              padding: ${isReceipt ? '4px 8px 12px' : '6px 28px 22px'};
            }
            .barcode { width: ${isReceipt ? '58mm' : '82mm'}; height: auto; display: block; }
            .footer {
              padding: 8px;
              color: #555;
              font-size: ${isReceipt ? '10px' : '12px'};
              text-align: center;
              border-top: 1px solid #ddd;
            }
            ${isA6 ? `
              body { font-size: 12px; }
              .sheet { width: 95mm; }
              .header { gap: 8px; padding: 6px 8px; }
              .logo { width: 65px; }
              .waybill { min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
              .section { padding: 6px 8px; }
              .section h2 { margin-bottom: 5px; font-size: 14px; }
              .line { font-size: 12px; line-height: 1.2; }
              .cod { padding: 8px; font-size: 16px; }
              .barcode-wrap { padding: 4px 8px 8px; }
              .barcode { width: 65mm; max-width: 100%; }
              .footer { padding: 5px; font-size: 9px; }
            ` : ''}
            @media print { .no-print { display: none !important; } }
          </style>
        </head>
        <body>
          <main class="sheet">
            <section class="header">
              <div class="brand">
                <img class="logo" src="/naveen-digital-studio-logo.jpeg" />
              </div>
              <div class="waybill">
                <div>Waybill ID :</div>
                <div>${escapeHtml(waybillId)}</div>
              </div>
            </section>

            <section class="section">
              <h2>Recipient Details</h2>
              <p class="line">Name: ${escapeHtml(form.customer_name || '-')}</p>
              <p class="line">Address: ${escapeHtml(form.customer_address || '-')}</p>
              <p class="line">Contact No: ${escapeHtml(recipientContact)}</p>
            </section>

            <section class="section">
              <h2>Pickup Details</h2>
              <p class="line">Name: <span class="strong">NAVEEN DIGITAL STUDIO</span></p>
              <p class="line">Address: ${escapeHtml(pickupAddress)}</p>
              <p class="line">Contact No: ${escapeHtml(pickupPhone)}</p>
              <p class="line">Weight: ${escapeHtml(parcelWeight)}</p>
              <p class="line">Order ID: ${escapeHtml(editingOrder?.order_number || '-')}</p>
              <p class="line">Courier: ${escapeHtml(courierName)}</p>
              <p class="line">Parcel Desc: ${escapeHtml(productName)} x ${escapeHtml(form.order_quantity || 1)}</p>
            </section>

            <div class="cod">COD : ${codAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} LKR</div>
            <div class="barcode-wrap">${barcodeSvg}</div>
            <div class="footer">Generated ${escapeHtml((generatedAt ? new Date(generatedAt) : new Date()).toLocaleString())} · Naveen Digital Studio</div>
          </main>
        </body>
      </html>`;
  }


export const PRINT_SIZES = ['A4','A5','A6','80MM','4X6'];
export function bulkCourierBillHtml(bills, size = 'A4') {
  if (!bills.length) throw new Error('No bills selected.');
  if (!PRINT_SIZES.includes(size)) throw new Error('Unsupported print size.');
  const documents = bills.map(bill => orderPrintHtml({ ...bill.snapshot, generatedAt: bill.generated_at, orderPrintSize: size }));
  const sheets = documents.map(html => html.match(/<body>([\s\S]*)<\/body>/)[1]).join('');
  return documents[0].replace(/<body>[\s\S]*<\/body>/, `<body>${sheets}</body>`)
    .replace('</style>', '.sheet { break-after: page; page-break-after: always; } .sheet:last-child { break-after: auto; page-break-after: auto; }</style>');
}
export function writeCourierPrintWindow(popup, html) {
  if (!popup || popup.closed) throw new Error('Print window was closed or blocked. Allow popups and reprint.');
  popup.document.open(); popup.document.write(html); popup.document.close(); popup.focus(); popup.print();
}
