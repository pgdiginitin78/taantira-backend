const ADDON_FEES = {
  ready_to_wear_free: 1499,
  ready_to_wear_custom: 1899,
  matching_blouse: 1200,
  petticoat: 650,
  gift_wrap: 150,
  tote_bag: 290,
  gift_box: 350,
};

const escapeHtml = (val) =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const formatInrNumber = (amount) =>
  Number(amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const getSelectedAddonList = (customOptions = {}) => {
  if (!customOptions || typeof customOptions !== 'object') return [];
  const list = [];
  if (customOptions.ready_to_wear === 'free_size') {
    list.push({
      key: 'ready_to_wear_free',
      label: 'Ready-to-Wear (Free Size)',
      price: ADDON_FEES.ready_to_wear_free,
    });
  } else if (customOptions.ready_to_wear === 'customise') {
    list.push({
      key: 'ready_to_wear_custom',
      label: 'Ready-to-Wear (Customise)',
      price: ADDON_FEES.ready_to_wear_custom,
    });
  }
  if (customOptions.matching_blouse) {
    list.push({
      key: 'matching_blouse',
      label: 'Custom Tailored Blouse',
      price: ADDON_FEES.matching_blouse,
    });
  }
  if (customOptions.petticoat) {
    list.push({
      key: 'petticoat',
      label: 'Cotton Satin Petticoat',
      price: ADDON_FEES.petticoat,
    });
  }
  if (customOptions.gift_wrap) {
    list.push({
      key: 'gift_wrap',
      label: 'Gift Wrap',
      price: ADDON_FEES.gift_wrap,
    });
  }
  if (customOptions.tote_bag) {
    list.push({
      key: 'tote_bag',
      label: 'Handloom Tote Bag',
      price: ADDON_FEES.tote_bag,
    });
  }
  if (customOptions.gift_box) {
    list.push({
      key: 'gift_box',
      label: 'Keepsake Box',
      price: ADDON_FEES.gift_box,
    });
  }
  return list;
};

const getMeasurementEntries = (customOptions = {}) => {
  const m = customOptions?.measurements;
  if (!m || typeof m !== 'object') return [];
  const rows = [];
  if (m.hip_in) rows.push({ label: 'Hip', value: `${m.hip_in} in` });
  if (m.waist_in) rows.push({ label: 'Waist', value: `${m.waist_in} in` });
  if (m.length_in) rows.push({ label: 'Length', value: `${m.length_in} in` });
  if (m.bust_in) rows.push({ label: 'Bust', value: `${m.bust_in} in` });
  return rows;
};

const computeLineItemBreakdown = (item = {}) => {
  const qty = Math.max(1, Number(item.quantity || 1));
  const unitPrice = Number(item.unit_price || 0);
  const custom = item.custom_options_json || {};
  const addons = getSelectedAddonList(custom);
  const addonPerPiece = addons.reduce((acc, a) => acc + Number(a.price || 0), 0);
  const baseUnitPrice = Math.max(0, unitPrice - addonPerPiece);
  const taxAmount = Number(item.tax_amount || 0);
  const lineTotal = Number(item.total_price || unitPrice * qty + taxAmount);
  return {
    qty,
    unitPrice,
    addonPerPiece,
    baseUnitPrice,
    addonsTotal: addonPerPiece * qty,
    baseTotal: baseUnitPrice * qty,
    taxAmount,
    lineTotal,
    addons,
    measurements: getMeasurementEntries(custom),
    blouseNotes: custom.blouse_stitching_notes || '',
    customisationNotes: custom.customisation_notes || '',
  };
};

const buildOrderBillData = (order = {}) => {
  const items = Array.isArray(order.items) ? order.items : [];
  let itemsBaseTotal = 0;
  let addonsGrandTotal = 0;

  const detailedItems = items.map((item) => {
    const info = computeLineItemBreakdown(item);
    itemsBaseTotal += info.baseTotal;
    addonsGrandTotal += info.addonsTotal;
    return { item, info };
  });

  const subtotal = Number(order.subtotal ?? itemsBaseTotal + addonsGrandTotal);
  const discountAmount = Number(order.discount_amount || 0);
  const taxAmount = Number(order.tax_amount || 0);
  const shippingFee = Number(order.shipping_fee || 0);
  const totalAmount = Number(order.total_amount || 0);

  return {
    detailedItems,
    itemsBaseTotal,
    addonsGrandTotal,
    subtotal,
    discountAmount,
    taxAmount,
    shippingFee,
    totalAmount,
  };
};

const buildOrderReceiptHtml = (order = {}, options = {}) => {
  const addr = order.shippingAddress || {};
  const customer = order.customer || {};
  const payments = Array.isArray(order.payments) ? order.payments : [];
  const utr = payments[0]?.customer_utr || '';
  const bill = buildOrderBillData(order);
  const placedStr = order.placed_at
    ? new Date(order.placed_at).toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : new Date().toLocaleString('en-IN');

  const itemRowsHtml = bill.detailedItems
    .map(({ item, info }) => {
      const addonTags =
        info.addons.length > 0
          ? `<div style="margin-top:6px;font-size:12px;color:#641B32;"><strong>Selected Add-ons:</strong> ${info.addons
              .map((a) => `${escapeHtml(a.label)} (+Rs ${formatInrNumber(a.price)})`)
              .join(' &middot; ')}</div>`
          : '';
      const measureHtml =
        info.measurements.length > 0
          ? `<div style="margin-top:4px;font-size:12px;color:#3D1023;background:#FCF7F1;border:1px solid #E5D7CB;border-radius:6px;padding:6px 8px;"><strong>Captured Measurements:</strong> ${info.measurements
              .map((m) => `${escapeHtml(m.label)}: <strong>${escapeHtml(m.value)}</strong>`)
              .join(' &bull; ')}</div>`
          : '';
      const notesHtml =
        info.blouseNotes || info.customisationNotes
          ? `<div style="margin-top:4px;font-size:11px;color:#5B2A3C;">${
              info.blouseNotes ? `Tailoring Notes: ${escapeHtml(info.blouseNotes)}` : ''
            }${info.blouseNotes && info.customisationNotes ? ' | ' : ''}${
              info.customisationNotes ? `Custom Note: ${escapeHtml(info.customisationNotes)}` : ''
            }</div>`
          : '';

      return `
        <tr>
          <td style="padding:12px 10px;border-bottom:1px solid #EFE2E5;vertical-align:top;">
            <div style="font-size:13px;font-weight:700;color:#3D1023;">${escapeHtml(item.product_name)}</div>
            <div style="margin-top:3px;font-size:11px;color:#6F545E;">
              SKU: ${escapeHtml(item.sku || '—')} &bull; Shade: ${escapeHtml(item.color_name || 'Signature Hue')} &bull; Size: ${escapeHtml(item.size || 'Free Size')}
            </div>
            ${addonTags}
            ${measureHtml}
            ${notesHtml}
          </td>
          <td align="center" style="padding:12px 8px;border-bottom:1px solid #EFE2E5;vertical-align:top;font-size:13px;color:#3D1023;">${info.qty}</td>
          <td align="right" style="padding:12px 8px;border-bottom:1px solid #EFE2E5;vertical-align:top;font-size:12px;color:#3D1023;">
            Rs ${formatInrNumber(info.baseUnitPrice)}
            ${
              info.addonPerPiece > 0
                ? `<div style="font-size:11px;color:#641B32;">+ Rs ${formatInrNumber(info.addonPerPiece)} add-ons</div>`
                : ''
            }
          </td>
          <td align="right" style="padding:12px 8px;border-bottom:1px solid #EFE2E5;vertical-align:top;font-size:12px;color:#5B2A3C;">Rs ${formatInrNumber(info.taxAmount)}</td>
          <td align="right" style="padding:12px 10px;border-bottom:1px solid #EFE2E5;vertical-align:top;font-size:13px;font-weight:700;color:#641B32;">Rs ${formatInrNumber(info.lineTotal)}</td>
        </tr>`;
    })
    .join('');

  const addressParts = [
    addr.address_line1,
    addr.address_line2,
    addr.landmark ? `Near ${addr.landmark}` : '',
    addr.taluka ? `Taluka ${addr.taluka}` : '',
    [addr.city, addr.district && addr.district !== addr.city ? addr.district : ''].filter(Boolean).join(', '),
    [addr.state, addr.pincode].filter(Boolean).join(' - '),
  ].filter(Boolean);

  const otpBanner =
    options.includeOtp && order.delivery_otp_code
      ? `<div style="margin:18px 0;padding:14px 18px;background:#FFF9F2;border:1px dashed #C39A52;border-radius:10px;text-align:center;">
           <div style="font-size:11px;font-weight:700;letter-spacing:0.14em;color:#641B32;text-transform:uppercase;">Secure Parcel Handover OTP</div>
           <div style="margin-top:6px;font-family:monospace;font-size:26px;font-weight:700;letter-spacing:6px;color:#3D1023;">${escapeHtml(order.delivery_otp_code)}</div>
           <div style="margin-top:4px;font-size:11px;color:#6F545E;">Share this 6-digit OTP only at parcel delivery inspection.</div>
         </div>`
      : '';

  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Order Receipt ${escapeHtml(order.order_number)} - Taantira</title></head>
<body style="margin:0;padding:20px;background:#FAF5F0;font-family:Arial,Helvetica,sans-serif;color:#3D1023;">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:740px;margin:0 auto;background:#FFFFFF;border:1px solid #E5D7CB;border-radius:14px;overflow:hidden;">
    <tr>
      <td style="background:#641B32;padding:24px 28px;color:#FFF9F2;">
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td>
              <div style="font-family:Georgia,serif;font-size:24px;letter-spacing:0.2em;font-weight:700;">TAANTIRA</div>
              <div style="margin-top:4px;font-size:12px;color:#F3DCE1;">Handloom Sarees &amp; Heritage Jewellery Atelier</div>
            </td>
            <td align="right" style="vertical-align:top;">
              <div style="font-size:11px;letter-spacing:0.16em;text-transform:uppercase;color:#F7E8D0;">Tax Invoice &amp; Order Receipt</div>
              <div style="margin-top:4px;font-family:monospace;font-size:16px;font-weight:700;color:#FFFFFF;">${escapeHtml(order.order_number)}</div>
              <div style="margin-top:3px;font-size:11px;color:#F3DCE1;">Placed: ${escapeHtml(placedStr)}</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:24px 28px;">
        <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:18px;">
          <tr>
            <td width="52%" style="vertical-align:top;padding-right:12px;">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.12em;color:#8E6528;">Billed &amp; Shipped To</div>
              <div style="margin-top:6px;font-size:13px;font-weight:700;color:#3D1023;">${escapeHtml(addr.recipient_name || customer.full_name || 'Patron')}</div>
              <div style="margin-top:3px;font-size:12px;line-height:1.5;color:#5B2A3C;">${addressParts.map(escapeHtml).join('<br/>')}</div>
              <div style="margin-top:4px;font-size:12px;color:#5B2A3C;">Phone: ${escapeHtml(addr.phone || customer.phone || '—')}</div>
              ${addr.email || customer.email ? `<div style="font-size:12px;color:#5B2A3C;">Email: ${escapeHtml(addr.email || customer.email)}</div>` : ''}
            </td>
            <td width="48%" style="vertical-align:top;background:#FCF7F1;border:1px solid #EFE2E5;border-radius:10px;padding:12px 14px;">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.12em;color:#8E6528;">Billing &amp; Dispatch Details</div>
              <div style="margin-top:6px;font-size:12px;line-height:1.65;color:#3D1023;">
                Order Status: <strong style="text-transform:capitalize;">${escapeHtml(String(order.status || 'new').replace(/_/g, ' '))}</strong><br/>
                Payment: <strong style="text-transform:uppercase;">${escapeHtml(String(order.payment_method || '').replace(/_/g, ' '))}</strong> (<span style="text-transform:capitalize;">${escapeHtml(String(order.payment_status || 'pending').replace(/_/g, ' '))}</span>)<br/>
                Dispatch: <span>${order.delivery_mode === 'own_partner' ? 'Taantira White-Glove Partner' : 'Insured National Air Courier'}</span>
                ${utr ? `<br/>UTR Ref: <strong>${escapeHtml(utr)}</strong>` : ''}
                ${order.coupon_code ? `<br/>Privilege Coupon: <strong>${escapeHtml(order.coupon_code)}</strong>` : ''}
              </div>
            </td>
          </tr>
        </table>

        ${otpBanner}

        <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #EFE2E5;border-radius:10px;overflow:hidden;">
          <thead>
            <tr style="background:#F5E7E8;">
              <th align="left" style="padding:10px;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#641B32;">Item, Tailoring &amp; Measurements</th>
              <th align="center" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#641B32;">Qty</th>
              <th align="right" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#641B32;">Unit Rate</th>
              <th align="right" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#641B32;">GST</th>
              <th align="right" style="padding:10px;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#641B32;">Line Total</th>
            </tr>
          </thead>
          <tbody>
            ${itemRowsHtml}
          </tbody>
        </table>

        <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:18px;">
          <tr>
            <td width="50%" style="vertical-align:top;padding-right:16px;font-size:11px;line-height:1.55;color:#6F545E;">
              <strong>Boutique Guarantee:</strong><br/>
              Complimentary Fall &amp; Edging included on eligible sarees. Custom-tailored garments &amp; keepsake packaging are crafted to your captured specifications.
              ${order.notes ? `<div style="margin-top:8px;color:#3D1023;"><strong>Order Note:</strong> ${escapeHtml(order.notes)}</div>` : ''}
            </td>
            <td width="50%" style="vertical-align:top;">
              <table width="100%" cellpadding="5" cellspacing="0" style="font-size:12.5px;color:#3D1023;background:#FCF7F1;border:1px solid #E5D7CB;border-radius:10px;padding:10px 14px;">
                <tr>
                  <td>Items Base Total</td>
                  <td align="right"><strong>Rs ${formatInrNumber(bill.itemsBaseTotal)}</strong></td>
                </tr>
                ${
                  bill.addonsGrandTotal > 0
                    ? `<tr><td style="color:#641B32;">Tailoring &amp; Gifting Add-ons</td><td align="right" style="color:#641B32;"><strong>+ Rs ${formatInrNumber(bill.addonsGrandTotal)}</strong></td></tr>`
                    : ''
                }
                <tr>
                  <td style="border-top:1px dashed #E5D7CB;padding-top:6px;">Subtotal</td>
                  <td align="right" style="border-top:1px dashed #E5D7CB;padding-top:6px;"><strong>Rs ${formatInrNumber(bill.subtotal)}</strong></td>
                </tr>
                ${
                  bill.discountAmount > 0
                    ? `<tr><td style="color:#047857;">Privilege Coupon${order.coupon_code ? ` (${escapeHtml(order.coupon_code)})` : ''}</td><td align="right" style="color:#047857;"><strong>- Rs ${formatInrNumber(bill.discountAmount)}</strong></td></tr>`
                    : ''
                }
                <tr>
                  <td>Taxes (GST)</td>
                  <td align="right">Rs ${formatInrNumber(bill.taxAmount)}</td>
                </tr>
                <tr>
                  <td>Shipping / Insured Dispatch</td>
                  <td align="right">${bill.shippingFee === 0 ? 'Complimentary' : `Rs ${formatInrNumber(bill.shippingFee)}`}</td>
                </tr>
                <tr>
                  <td style="border-top:1px solid #D9A0A9;padding-top:8px;font-size:14px;font-weight:700;color:#641B32;">Grand Total</td>
                  <td align="right" style="border-top:1px solid #D9A0A9;padding-top:8px;font-size:16px;font-weight:700;color:#641B32;">Rs ${formatInrNumber(bill.totalAmount)}</td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="background:#FAF5F0;border-top:1px solid #EFE2E5;padding:14px 28px;font-size:11px;color:#6F545E;text-align:center;">
        Thank you for preserving Indian handloom heritage with Taantira. Save or print this document for your official tax &amp; tailoring records.
      </td>
    </tr>
  </table>
</body>
</html>`;
};

const buildOrderReceiptText = (order = {}) => {
  const bill = buildOrderBillData(order);
  const addr = order.shippingAddress || {};
  const lines = [
    `TAANTIRA — OFFICIAL ORDER RECEIPT & TAX BILL`,
    `Order Number: ${order.order_number}`,
    `Status: ${order.status} | Payment: ${order.payment_method} (${order.payment_status})`,
    order.delivery_otp_code ? `Handover OTP: ${order.delivery_otp_code}` : null,
    ``,
    `Ship To: ${addr.recipient_name || order.customer?.full_name || ''}`,
    `${addr.address_line1 || ''}, ${addr.taluka ? `${addr.taluka}, ` : ''}${addr.city || ''}, ${addr.state || ''} - ${addr.pincode || ''}`,
    ``,
    `ITEMS:`,
  ].filter((x) => x !== null);

  for (const { item, info } of bill.detailedItems) {
    lines.push(
      `- ${item.product_name} (${item.color_name || 'Standard'}, Size: ${item.size || 'Free Size'}) x ${info.qty} = Rs ${formatInrNumber(info.lineTotal)}`
    );
    if (info.addons.length > 0) {
      lines.push(`  Add-ons: ${info.addons.map((a) => `${a.label} (+Rs ${a.price})`).join(', ')}`);
    }
    if (info.measurements.length > 0) {
      lines.push(`  Measurements: ${info.measurements.map((m) => `${m.label}: ${m.value}`).join(', ')}`);
    }
    if (info.blouseNotes) lines.push(`  Tailoring Notes: ${info.blouseNotes}`);
  }

  lines.push(
    ``,
    `Items Base Total: Rs ${formatInrNumber(bill.itemsBaseTotal)}`,
    ...(bill.addonsGrandTotal > 0 ? [`Tailoring & Gifting Add-ons: + Rs ${formatInrNumber(bill.addonsGrandTotal)}`] : []),
    `Subtotal: Rs ${formatInrNumber(bill.subtotal)}`,
    ...(bill.discountAmount > 0 ? [`Coupon Discount (${order.coupon_code || ''}): - Rs ${formatInrNumber(bill.discountAmount)}`] : []),
    `Taxes (GST): Rs ${formatInrNumber(bill.taxAmount)}`,
    `Shipping: ${bill.shippingFee === 0 ? 'Complimentary' : `Rs ${formatInrNumber(bill.shippingFee)}`}`,
    `GRAND TOTAL: Rs ${formatInrNumber(bill.totalAmount)}`
  );
  return lines.join('\n');
};

module.exports = {
  ADDON_FEES,
  getSelectedAddonList,
  getMeasurementEntries,
  computeLineItemBreakdown,
  buildOrderBillData,
  buildOrderReceiptHtml,
  buildOrderReceiptText,
};
