const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/index');
const {
  checkEmailSchema,
  registerRequestOtpSchema,
  registerSchema,
  loginSchema,
  addressSchema,
} = require('../src/validators/auth.validators');
const {
  checkoutSchema,
  upiSubmitSchema,
} = require('../src/validators/order.validators');
const {
  partnerRegisterSchema,
  completeDeliveryOtpSchema,
} = require('../src/validators/delivery.validators');
const {
  calculateCustomOptionFee,
  roundCurrency,
} = require('../src/services/pricing.service');
const { requireRoles, requirePermissions } = require('../src/middleware/rbac');
const { hasValidMagicBytes } = require('../src/middleware/upload');
const { stripSubdistrictSuffix } = require('../src/services/pincodeLookup.service');

const requestJson = (server, method, path, body = null, headers = {}) =>
  new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, headers: res.headers, body: data });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });

test('GET /api/health returns exact success contract and security headers', async () => {
  const app = createApp();
  const server = app.listen(0);
  try {
    const res = await requestJson(server, 'GET', '/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      success: true,
      message: 'Taantira API is running',
    });
    assert.ok(res.headers['x-content-type-options']);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Protected endpoints reject unauthenticated requests with 401', async () => {
  const app = createApp();
  const server = app.listen(0);
  try {
    const [ordersRes, adminRes, deliveryRes] = await Promise.all([
      requestJson(server, 'GET', '/api/orders'),
      requestJson(server, 'GET', '/api/admin/dashboard'),
      requestJson(server, 'GET', '/api/delivery/partner/dashboard'),
    ]);
    assert.equal(ordersRes.status, 401);
    assert.equal(adminRes.status, 401);
    assert.equal(deliveryRes.status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Yup middleware rejects invalid register/checkout/OTP payloads with 422 before hitting DB', async () => {
  const app = createApp();
  const server = app.listen(0);
  try {
    const badReg = await requestJson(server, 'POST', '/api/auth/register', {
      full_name: 'A',
      email: 'not-an-email',
      phone: '12',
      password: '123',
    });
    assert.equal(badReg.status, 422);
    assert.equal(badReg.body.code, 'VALIDATION_ERROR');
    assert.ok(badReg.body.errors.email);
    assert.ok(badReg.body.errors.password);
    assert.ok(badReg.body.errors.otp);

    const disposableCheck = await requestJson(server, 'POST', '/api/auth/check-email', {
      email: 'fakeuser@mailinator.com',
    });
    assert.equal(disposableCheck.status, 422);
    assert.equal(disposableCheck.body.code, 'DISPOSABLE_EMAIL_NOT_ALLOWED');

    const badLogin = await requestJson(server, 'POST', '/api/auth/login', {
      email: 'not-an-email',
      password: '',
    });
    assert.equal(badLogin.status, 422);

    const unauthPartner = await requestJson(server, 'POST', '/api/delivery/partners/register', {
      full_name: 'Partner',
      email: 'bad',
    });
    assert.equal(unauthPartner.status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Yup schemas enforce business constraints across auth, checkout, UPI, and delivery OTP', async () => {
  await assert.rejects(() => loginSchema.validate({ email: 'bad', password: '' }));
  await assert.rejects(() => addressSchema.validate({ pincode: '4000' }));
  await assert.rejects(() => upiSubmitSchema.validate({ utr_number: '12' }));
  await assert.rejects(() => completeDeliveryOtpSchema.validate({ otp: '12ab' }));
  await assert.rejects(() =>
    checkoutSchema.validate({ payment_method: 'stripe', delivery_mode: 'own_partner' })
  );

  await assert.rejects(() => checkEmailSchema.validate({ email: 'bad' }));
  await assert.rejects(() =>
    registerSchema.validate({
      full_name: 'Kavya Sharma',
      email: 'kavya@taantira.com',
      phone: '9820012345',
      password: 'StrongPassword@1',
    })
  );

  const validOtpRequest = await registerRequestOtpSchema.validate({
    full_name: 'Kavya Sharma',
    email: 'KAVYA@TAANTIRA.COM',
    phone: '9820012345',
    password: 'StrongPassword@1',
  });
  assert.equal(validOtpRequest.email, 'kavya@taantira.com');

  const validReg = await registerSchema.validate({
    full_name: 'Kavya Sharma',
    email: 'KAVYA@TAANTIRA.COM',
    phone: '9820012345',
    password: 'StrongPassword@1',
    otp: '482910',
  });
  assert.equal(validReg.email, 'kavya@taantira.com');
  assert.equal(validReg.otp, '482910');

  const {
    forgotPasswordRequestOtpSchema,
    forgotPasswordVerifyOtpSchema,
    resetPasswordSchema,
  } = require('../src/validators/auth.validators');
  await assert.rejects(() => resetPasswordSchema.validate({ email: 'a@b.com', otp: '12', password: 'short' }));
  const validReset = await resetPasswordSchema.validate({
    email: 'KAVYA@TAANTIRA.COM',
    otp: '654321',
    password: 'NewPassword1',
  });
  assert.equal(validReset.email, 'kavya@taantira.com');
  assert.equal(validReset.otp, '654321');
  assert.equal(
    (await forgotPasswordRequestOtpSchema.validate({ email: 'KAVYA@TAANTIRA.COM' })).email,
    'kavya@taantira.com'
  );
  assert.equal(
    (await forgotPasswordVerifyOtpSchema.validate({ email: 'KAVYA@TAANTIRA.COM', otp: '654321' })).otp,
    '654321'
  );

  const validOtp = await completeDeliveryOtpSchema.validate({ otp: '482910', cod_collected: true });
  assert.equal(validOtp.otp, '482910');

  const validPartner = await partnerRegisterSchema.validate({
    full_name: 'Rohan Patil',
    email: 'rohan@taantira.com',
    phone: '9820098200',
    password: 'StrongPassword@1',
    address: '12 MG Road',
    city: 'Mumbai',
    state: 'Maharashtra',
    pincode: '400001',
    service_pincodes: ['400001', '400050'],
    vehicle_type: 'Electric Scooter',
    vehicle_number: 'MH01EV1001',
    doc_type: 'Driving Licence',
    doc_number_masked: 'MH01-XXXX-1001',
  });
  assert.equal(validPartner.pincode, '400001');
});

test('Pricing helper only charges blouse/petticoat add-ons when category supports them', () => {
  const sareeCategory = {
    supports_blouse_option: true,
    supports_petticoat_option: true,
    supports_gift_options: true,
  };
  const dressCategory = {
    supports_blouse_option: false,
    supports_petticoat_option: false,
    supports_gift_options: true,
  };
  const options = { matching_blouse: true, petticoat: true, gift_wrap: true };

  assert.equal(calculateCustomOptionFee(options, sareeCategory), 2000);
  assert.equal(calculateCustomOptionFee(options, dressCategory), 150);
  assert.equal(roundCurrency(10.005), 10.01);
});

test('RBAC middleware enforces roles and permissions cleanly', () => {
  const nextCalls = [];
  const next = (err) => nextCalls.push(err || 'OK');

  const permCheck = requirePermissions('payments.manage');
  permCheck({ user: { roles: ['customer'], permissions: [] } }, {}, next);
  assert.equal(nextCalls[0].statusCode, 403);

  permCheck({ user: { roles: ['finance_manager'], permissions: ['payments.manage'] } }, {}, next);
  assert.equal(nextCalls[1], 'OK');

  const roleCheck = requireRoles('delivery_partner');
  roleCheck({ user: { roles: ['super_admin'] } }, {}, next);
  assert.equal(nextCalls[2], 'OK');
});

test('Upload magic-byte verifier validates real image signatures and rejects spoofed files', () => {
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const fakePng = Buffer.from('not a real png file here');

  assert.equal(hasValidMagicBytes(pngHeader, 'image/png'), true);
  assert.equal(hasValidMagicBytes(fakePng, 'image/png'), false);
});

test('Saree catalogue enforces 7 main categories, 42 subcategories, 210 unique sarees, and zero duplicated images', () => {
  const { MAIN_CATEGORIES, JEWELLERY_CATEGORY } = require('../src/data/sareeCatalogueData');

  assert.equal(MAIN_CATEGORIES.length, 7);
  const subCategories = MAIN_CATEGORIES.flatMap((m) => m.subcategories);
  assert.equal(subCategories.length, 42);

  const allProducts = [];
  const nameSet = new Set();
  const slugSet = new Set();
  const skuSet = new Set();
  const imageOwnerMap = new Map();

  for (const main of MAIN_CATEGORIES) {
    for (const sub of main.subcategories) {
      assert.equal(sub.products.length, 5, `${sub.slug} must contain exactly 5 sarees`);
      for (const prod of sub.products) {
        assert.ok(!nameSet.has(prod.name), `Duplicate saree name: ${prod.name}`);
        assert.ok(!slugSet.has(prod.slug), `Duplicate saree slug: ${prod.slug}`);
        assert.ok(!skuSet.has(prod.sku), `Duplicate saree SKU: ${prod.sku}`);
        nameSet.add(prod.name);
        slugSet.add(prod.slug);
        skuSet.add(prod.sku);
        if (prod.image_url) {
          assert.ok(!imageOwnerMap.has(prod.image_url), `Image ${prod.image_url} reused on multiple products`);
          imageOwnerMap.set(prod.image_url, prod.slug);
        }
        allProducts.push({ ...prod, mainSlug: main.slug, subSlug: sub.slug });
      }
    }
  }

  assert.equal(allProducts.length, 210);
  const nauvariCount = allProducts.filter((p) => p.mainSlug === 'nauvari-sarees').length;
  assert.equal(nauvariCount, 30);
  assert.ok(!imageOwnerMap.has(JEWELLERY_CATEGORY.product.image_url));
});

test('Catalogue filter service supports multi-select Category, Subcategory, Fabric, Search, and empty states', () => {
  const { MAIN_CATEGORIES, JEWELLERY_CATEGORY } = require('../src/data/sareeCatalogueData');
  const {
    filterCatalogueRecords,
    buildGalleryAngles,
    getMatchingJewellery,
  } = require('../src/services/catalogueFilter.service');

  const built = [];
  for (const main of MAIN_CATEGORIES) {
    for (const sub of main.subcategories) {
      for (const prod of sub.products) {
        built.push({
          ...prod,
          fabric: sub.fabric,
          primaryCategory: { slug: sub.slug, name: sub.name, parent: { slug: main.slug, name: main.name } },
          images: prod.image_url ? [{ image_url: prod.image_url, sort_order: 1, is_primary: true }] : [],
          variants: [{ id: 1, stock_qty: 12 }],
        });
      }
    }
  }
  built.push({
    ...JEWELLERY_CATEGORY.product,
    primaryCategory: { slug: 'jewellery', name: JEWELLERY_CATEGORY.name, parent: null },
    images: [{ image_url: JEWELLERY_CATEGORY.product.image_url, sort_order: 1, is_primary: true }],
    variants: [{ id: 999, stock_qty: 20 }],
  });

  const banarasiAndKanjivaram = filterCatalogueRecords(built, {
    categories: ['banarasi-sarees', 'kanjivaram-sarees'],
  });
  assert.equal(banarasiAndKanjivaram.length, 50);

  const mixedSub = filterCatalogueRecords(built, {
    subcategories: ['pure-banarasi-silk', 'peshwai-nauvari'],
  });
  assert.equal(mixedSub.length, 10);

  const organzaAndLinen = filterCatalogueRecords(built, { fabrics: ['Organza', 'Linen'] });
  assert.equal(organzaAndLinen.length, 25);

  const combinedNauvariCotton = filterCatalogueRecords(built, {
    categories: ['nauvari-sarees'],
    fabrics: ['Cotton'],
  });
  assert.equal(combinedNauvariCotton.length, 15);

  const searchMatches = filterCatalogueRecords(built, { q: 'Paithani' });
  assert.ok(searchMatches.length >= 20);

  const impossible = filterCatalogueRecords(built, {
    categories: ['banarasi-sarees'],
    fabrics: ['Linen'],
  });
  assert.equal(impossible.length, 0);

  const aaradhya = built.find((p) => p.slug === 'aaradhya-burgundy-banarasi-silk-saree');
  const angles = buildGalleryAngles(aaradhya);
  assert.equal(angles.length, 5);
  assert.equal(angles[0].status, 'available');
  assert.equal(angles[1].status, 'image-needed');
  assert.equal(angles[4].status, 'image-needed');

  const nauvariJewels = getMatchingJewellery('nauvari-sarees');
  assert.ok(nauvariJewels.some((j) => j.name.includes('Nath')));
});

test('Super Admin exclusive RBAC blocks non-super_admin staff from Category/Subcategory/Product routes', () => {
  const onlySuperAdmin = requireRoles('super_admin');
  const results = [];
  const next = (err) => results.push(err || 'OK');

  onlySuperAdmin({ user: { roles: ['catalogue_manager'], permissions: ['catalogue.manage'] } }, {}, next);
  onlySuperAdmin({ user: { roles: ['customer'], permissions: [] } }, {}, next);
  onlySuperAdmin({ user: { roles: ['super_admin'], permissions: [] } }, {}, next);

  assert.equal(results[0].statusCode, 403);
  assert.equal(results[1].statusCode, 403);
  assert.equal(results[2], 'OK');
});

test('Pincode subdistrict normalizer cleans Taluka labels and invalid PIN rejects cleanly', async () => {
  assert.equal(stripSubdistrictSuffix('Haveli Subdistrict'), 'Haveli');
  assert.equal(stripSubdistrictSuffix('Mulshi Taluka'), 'Mulshi');

  const app = createApp();
  const server = app.listen(0);
  try {
    const badPin = await requestJson(server, 'GET', '/api/checkout/pincode/4110');
    assert.equal(badPin.status, 400);
    assert.equal(badPin.body.code, 'INVALID_PINCODE');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Catalogue schemas and buildGalleryAngles support multi-color variants with per-variant angle images', async () => {
  const { productSchema, productUpdateSchema } = require('../src/validators/catalogue.validators');
  const { buildGalleryAngles } = require('../src/services/catalogueFilter.service');

  const validMultiVariantPayload = await productSchema.validate({
    name: 'Test Heritage Silk Saree',
    slug: 'test-heritage-silk-saree',
    sku: 'TAN-TEST-01',
    primary_category_id: 2,
    description: 'Handwoven pure silk saree with multiple colour variants.',
    base_price: 15000,
    sale_price: 12900,
    fabric: 'Pure Silk',
    variants: [
      {
        sku: 'TAN-TEST-01-WB',
        size: 'Free Size',
        color_name: 'Wine Burgundy',
        color_hex: '#641B32',
        stock_qty: 10,
      },
      {
        sku: 'TAN-TEST-01-EG',
        size: 'Free Size',
        color_name: 'Emerald Green',
        color_hex: '#125236',
        price_override: 13500,
        stock_qty: 6,
        gallery_images: [
          { angle_key: 'front', sort_order: 1, image_url: '/api/media/901' },
          { angle_key: 'border', sort_order: 4, image_url: '/api/media/902' },
        ],
      },
    ],
  });
  assert.equal(validMultiVariantPayload.variants.length, 2);
  assert.equal(validMultiVariantPayload.variants[1].gallery_images.length, 2);

  const validUpdate = await productUpdateSchema.validate({
    variants: [
      {
        id: 10,
        sku: 'TAN-TEST-01-WB',
        size: 'Free Size',
        color_name: 'Wine Burgundy',
        color_hex: '#641B32',
        stock_qty: 8,
      },
    ],
  });
  assert.equal(validUpdate.variants[0].id, 10);

  const mockProduct = {
    name: 'Test Silk Saree',
    primaryCategory: { slug: 'pure-banarasi-silk', parent: { slug: 'banarasi-sarees' } },
    images: [
      { variant_id: null, sort_order: 1, image_url: '/base-front.jpg' },
      { variant_id: 22, sort_order: 1, image_url: '/emerald-front.jpg' },
      { variant_id: 22, sort_order: 4, image_url: '/emerald-border.jpg' },
    ],
  };

  const baseAngles = buildGalleryAngles(mockProduct, 11);
  assert.equal(baseAngles[0].image_url, '/base-front.jpg');
  assert.equal(baseAngles[1].status, 'image-needed');

  const emeraldAngles = buildGalleryAngles(mockProduct, 22);
  assert.equal(emeraldAngles[0].image_url, '/emerald-front.jpg');
  assert.equal(emeraldAngles[3].image_url, '/emerald-border.jpg');
  assert.equal(emeraldAngles[1].status, 'image-needed');
});

test('cartItemUpdateSchema validates custom_options updates and calculateCustomOptionFee handles parent category fallback', async () => {
  const { cartItemUpdateSchema } = require('../src/validators/order.validators');

  const validQtyOnly = await cartItemUpdateSchema.validate({ quantity: 2 });
  assert.equal(validQtyOnly.quantity, 2);
  assert.equal(validQtyOnly.custom_options, undefined);

  const validAddonsUpdate = await cartItemUpdateSchema.validate({
    custom_options: {
      matching_blouse: true,
      blouse_stitching_notes: 'Princess cut, 36 bust',
      petticoat: true,
      gift_wrap: true,
      gift_box: false,
    },
  });
  assert.equal(validAddonsUpdate.custom_options.matching_blouse, true);
  assert.equal(validAddonsUpdate.custom_options.petticoat, true);

  await assert.rejects(() => cartItemUpdateSchema.validate({}));

  const feeWithParentFallback = calculateCustomOptionFee(
    {
      matching_blouse: true,
      petticoat: true,
      gift_wrap: true,
      gift_box: true,
    },
    {
      supports_blouse_option: false,
      supports_petticoat_option: false,
      parent: {
        supports_blouse_option: true,
        supports_petticoat_option: true,
        supports_gift_options: true,
      },
    }
  );
  assert.equal(feeWithParentFallback, 1200 + 650 + 150 + 350);

  const feeWhenGiftDisabledOnChild = calculateCustomOptionFee(
    {
      matching_blouse: true,
      petticoat: true,
      gift_wrap: true,
      gift_box: true,
    },
    {
      supports_blouse_option: false,
      supports_petticoat_option: false,
      supports_gift_options: false,
      parent: {
        supports_blouse_option: true,
        supports_petticoat_option: true,
        supports_gift_options: true,
      },
    }
  );
  assert.equal(feeWhenGiftDisabledOnChild, 1200 + 650);
});

test('Ready-to-wear fee, measurements schema, and itemized order receipt HTML/text templates work properly', async () => {
  const { cartItemAddSchema } = require('../src/validators/order.validators');
  const { buildOrderReceiptHtml, buildOrderReceiptText } = require('../src/utils/orderBill');

  const validatedItem = await cartItemAddSchema.validate({
    product_id: 1,
    variant_id: 1,
    quantity: 1,
    custom_options: {
      ready_to_wear: 'customise',
      measurements: { hip_in: '38', waist_in: '30', length_in: '40', bust_in: '36' },
      matching_blouse: true,
      gift_wrap: true,
      tote_bag: true,
      gift_box: true,
    },
  });
  assert.equal(validatedItem.custom_options.ready_to_wear, 'customise');
  assert.equal(validatedItem.custom_options.measurements.hip_in, '38');

  const rtwFee = calculateCustomOptionFee(validatedItem.custom_options, {
    supports_blouse_option: true,
    supports_petticoat_option: true,
    supports_gift_options: true,
  });
  assert.equal(rtwFee, 1899 + 1200 + 150 + 290 + 350);

  const mockOrder = {
    order_number: 'TAN-2026-999111',
    status: 'new',
    payment_method: 'cod',
    payment_status: 'pending',
    delivery_mode: 'own_partner',
    delivery_otp_code: '482910',
    subtotal: 18089,
    discount_amount: 1809,
    tax_amount: 814,
    shipping_fee: 0,
    total_amount: 17094,
    coupon_code: 'TAANTIRA10',
    placed_at: '2026-11-25T09:00:00.000Z',
    customer: { full_name: 'Meera Iyer', email: 'meera@taantira.com', phone: '9820020002' },
    shippingAddress: {
      recipient_name: 'Meera Iyer',
      address_line1: '14 Heritage Lane',
      taluka: 'Haveli',
      district: 'Pune',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411041',
      phone: '9820020002',
    },
    items: [
      {
        product_name: 'Banarasi Silk Saree',
        sku: 'TAN-BAN-01',
        color_name: 'Wine Burgundy',
        size: 'Free Size',
        quantity: 1,
        unit_price: 18089,
        tax_amount: 904,
        total_price: 18993,
        custom_options_json: validatedItem.custom_options,
      },
    ],
  };

  const billHtml = buildOrderReceiptHtml(mockOrder, { includeOtp: true });
  assert.ok(billHtml.includes('TAN-2026-999111'));
  assert.ok(billHtml.includes('Ready-to-Wear (Customise)'));
  assert.ok(billHtml.includes('Handloom Tote Bag'));
  assert.ok(billHtml.includes('Hip:'));
  assert.ok(billHtml.includes('38 in'));
  assert.ok(billHtml.includes('482910'));
  assert.ok(billHtml.includes('TAANTIRA10'));

  const billText = buildOrderReceiptText(mockOrder);
  assert.ok(billText.includes('GRAND TOTAL:'));
  assert.ok(billText.includes('Measurements:'));
});

test('errorHandler preserves operational AppError messages in production while masking unexpected 500 errors', () => {
  const { errorHandler } = require('../src/middleware/errorHandler');
  const { AppError } = require('../src/utils/errors');

  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const makeRes = () => {
      const state = { status: null, body: null };
      return {
        state,
        status(code) {
          state.status = code;
          return this;
        },
        json(payload) {
          state.body = payload;
          return this;
        },
      };
    };

    const resOp = makeRes();
    errorHandler(
      new AppError('SMTP settings missing on server', 503, 'EMAIL_SERVICE_UNCONFIGURED'),
      {},
      resOp,
      () => {}
    );
    assert.equal(resOp.state.status, 503);
    assert.equal(resOp.state.body.code, 'EMAIL_SERVICE_UNCONFIGURED');
    assert.equal(resOp.state.body.message, 'SMTP settings missing on server');

    const resCrash = makeRes();
    errorHandler(new Error('secret db stack info'), {}, resCrash, () => {});
    assert.equal(resCrash.state.status, 500);
    assert.equal(resCrash.state.body.message, 'Internal server error');
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
  }
});

test('assertOtpEmailServiceReady rejects with 503 EMAIL_SERVICE_UNCONFIGURED when SMTP and dev preview are both disabled', () => {
  const envConfig = require('../src/config/env');
  const { assertOtpEmailServiceReady } = require('../src/services/email.service');

  const prevHost = envConfig.smtp.host;
  const prevExpose = envConfig.otp.exposeDevOtp;
  envConfig.smtp.host = '';
  envConfig.otp.exposeDevOtp = false;
  try {
    assert.throws(
      () => assertOtpEmailServiceReady(),
      (err) => err.statusCode === 503 && err.code === 'EMAIL_SERVICE_UNCONFIGURED'
    );
  } finally {
    envConfig.smtp.host = prevHost;
    envConfig.otp.exposeDevOtp = prevExpose;
  }
});
