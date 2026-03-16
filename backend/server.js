import express from 'express';
import cors from 'cors';
import multer from 'multer';
import sharp from 'sharp';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import OpenAI from 'openai';
import { toFile } from 'openai/uploads';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3001;

// CORS and JSON parsing
app.use(cors());
app.use(express.json({ limit: '20mb' }));

// Multer setup for uploads
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const upload = multer({
  dest: uploadsDir,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
  },
});

// OpenAI client
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

if (!process.env.OPENAI_API_KEY) {
  console.warn('Warning: OPENAI_API_KEY is not set in .env');
}

// Helper: fetch a remote image URL and return its base64 representation
async function fetchUrlAsBase64(url) {
  const response = await fetch(url);
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer).toString('base64');
}

// Helper: delete a file safely
const deleteFileIfExists = async (filePath) => {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch {
    // ignore
  }
};

// Helper: classify itemType
const classifyItemType = (category, label = '') => {
  const text = `${category || ''} ${label || ''}`.toLowerCase();

  const isDainty = [
    'jewellery',
    'jewelry',
    'necklace',
    'ring',
    'earring',
    'earrings',
    'bracelet',
    'watch',
    'sunglasses',
    'brooch',
    'chain',
  ].some((k) => text.includes(k));

  if (isDainty) return 'dainty';

  const isClothing = [
    'top',
    'shirt',
    'tshirt',
    't-shirt',
    'dress',
    'jeans',
    'pants',
    'trousers',
    'jacket',
    'coat',
    'blouse',
    'skirt',
    'shorts',
  ].some((k) => text.includes(k));
  if (isClothing) return 'clothing';

  const isFootwear = [
    'shoes',
    'heels',
    'boots',
    'sneakers',
    'sandals',
    'trainer',
  ].some((k) => text.includes(k));
  if (isFootwear) return 'footwear';

  const isAccessory = ['bag', 'hat', 'scarf', 'belt'].some((k) =>
    text.includes(k)
  );
  if (isAccessory) return 'accessory';

  return 'clothing';
};

// Helper: compute crop box with padding
const computeCropBox = (meta, boundingBox, itemType) => {
  const { width: imgW, height: imgH } = meta;
  if (!imgW || !imgH) {
    throw new Error('Invalid image dimensions.');
  }

  const norm = boundingBox || {};
  const x = typeof norm.x === 'number' ? norm.x : 0;
  const y = typeof norm.y === 'number' ? norm.y : 0;
  const bw = typeof norm.width === 'number' ? norm.width : 1;
  const bh = typeof norm.height === 'number' ? norm.height : 1;

  let left = x * imgW;
  let top = y * imgH;
  let width = bw * imgW;
  let height = bh * imgH;

  let paddingFactor = 0.1;
  if (itemType === 'dainty') paddingFactor = 0.5;
  else if (itemType === 'footwear') paddingFactor = 0.15;
  else if (itemType === 'accessory') paddingFactor = 0.2;

  const padX = width * paddingFactor;
  const padY = height * paddingFactor;

  left -= padX;
  top -= padY;
  width += padX * 2;
  height += padY * 2;

  left = Math.max(0, Math.floor(left));
  top = Math.max(0, Math.floor(top));
  const maxWidth = imgW - left;
  const maxHeight = imgH - top;
  width = Math.min(Math.floor(width), maxWidth);
  height = Math.min(Math.floor(height), maxHeight);

  if (width <= 0 || height <= 0) {
    throw new Error('Computed crop region is invalid.');
  }

  return { left, top, width, height };
};

// Helper: apply sharp pipeline
const buildSharpPipeline = (inputBuffer, itemType) => {
  let pipeline = sharp(inputBuffer);

  if (itemType === 'dainty') {
    pipeline = pipeline
      .sharpen({ sigma: 2.5, m1: 0.5, m2: 3.5 })
      .modulate({ brightness: 1.15, saturation: 1.3 })
      .linear(1.2, -15)
      .resize(1024, 1024, {
        fit: 'contain',
        background: { r: 255, g: 255, b: 255, alpha: 1 },
      });
  } else {
    pipeline = pipeline
      .sharpen({ sigma: 1.2 })
      .modulate({ brightness: 1.05, saturation: 1.1 })
      .resize(1024, 1024, {
        fit: 'contain',
        background: { r: 255, g: 255, b: 255, alpha: 1 },
      });
  }

  return pipeline.png();
};

// POST /api/analyze
app.post('/api/analyze', upload.single('image'), async (req, res) => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ error: 'No image file uploaded.' });
  }

  const tempPath = file.path;

  try {
    const buffer = await fs.promises.readFile(tempPath);
    const base64 = buffer.toString('base64');
    const dataUrl = `data:${file.mimetype || 'image/png'};base64,${base64}`;

    const systemPrompt =
      'You are a fashion digitizer. Given a photo of a person wearing clothes and accessories, ' +
      'you must identify each distinct wearable product and return a clean JSON list. ' +
      'Each product represents something that could be sold separately on an ecommerce site. ' +
      'For each item, provide: ' +
      '"id" (short slug), "label" (human readable name), "category" ' +
      '(one of: "top", "bottom", "dress", "outerwear", "shoes", "bag", "jewellery", "accessory", "other"), ' +
      '"color" (concise like "black", "off‑white", "navy blue"), ' +
      '"description" (short styling note), ' +
      '"material" (e.g. cotton jersey, stainless steel, leather), ' +
      '"texture_details" (e.g. ribbed, smooth, brushed, polished), ' +
      '"pattern" (solid, striped, logo print, etc.), ' +
      '"hardware_details" (zips, buttons, buckles, clasps, metal colour), ' +
      '"brand_or_logo" (if any visible logo/monogram and where it appears), ' +
      '"accessory_type_details" (e.g. cuff bracelet, crossbody bag, aviator sunglasses, analog wristwatch), ' +
      '"closure_or_fastening" (e.g. buckle, clasp, zipper, button), ' +
      '"strap_or_band_style" (e.g. chain strap, leather band, elastic bracelet), ' +
      '"finish_and_shine" (e.g. high-polish silver, matte black, brushed gold), ' +
      '"boundingBox" with normalized 0-1 { "x", "y", "width", "height" } relative to image dimensions. ' +
      'Respond ONLY with valid JSON of the exact form {"items":[{...}]}.';

    const userText =
      'Detect every distinct fashion item (clothing, shoes, jewellery, bags, accessories) worn in this photo. ' +
      'Do not include body parts or background. Keep items granular but not microscopic (e.g. do not list each button).';

    const completion = await openai.chat.completions.create({
      model: 'gpt-4.1-mini',
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: systemPrompt,
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: userText },
            {
              type: 'image_url',
              image_url: {
                url: dataUrl,
              },
            },
          ],
        },
      ],
    });

    const content = completion.choices?.[0]?.message?.content ?? '';
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error('Could not parse AI response. Try again with a clearer photo.');
    }

    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    if (!items.length) {
      return res
        .status(200)
        .json({ items: [], warning: 'No wearable items detected in this photo.' });
    }

    return res.json({ items, imageBase64: base64 });
  } catch (err) {
    console.error('Error in /api/analyze:', err);
    return res
      .status(500)
      .json({ error: err.message || 'Something went wrong while analyzing the photo.' });
  } finally {
    await deleteFileIfExists(tempPath);
  }
});

// POST /api/generate
app.post('/api/generate', async (req, res) => {
  try {
    const {
      itemId,
      category,
      label,
      color,
      description,
      material,
      texture_details,
      pattern,
      hardware_details,
      brand_or_logo,
      accessory_type_details,
      closure_or_fastening,
      strap_or_band_style,
      finish_and_shine,
      boundingBox,
      imageBase64,
    } = req.body || {};

    console.log('[generate] Incoming body keys:', Object.keys(req.body || {}));

    if (!imageBase64) {
      return res.status(400).json({ error: 'Missing imageBase64 in request body.' });
    }

    const itemType = classifyItemType(category, label);
    console.log('[generate] itemId:', itemId, 'itemType:', itemType);

    const originalBuffer = Buffer.from(imageBase64, 'base64');
    let cropBuffer = originalBuffer;

    // STEP B: crop with smart padding
    try {
      const meta = await sharp(originalBuffer).metadata();
      console.log('[generate] original image metadata:', meta);
      const box = computeCropBox(meta, boundingBox, itemType);
      console.log('[generate] computed crop box:', box);
      cropBuffer = await sharp(originalBuffer)
        .extract({
          left: box.left,
          top: box.top,
          width: box.width,
          height: box.height,
        })
        .toBuffer();
    } catch (cropErr) {
      console.error('[generate] Crop failed, falling back to original image:', cropErr);
      cropBuffer = originalBuffer;
    }

    // STEP C: category-specific enhancement
    let enhancedBuffer = cropBuffer;
    try {
      enhancedBuffer = await buildSharpPipeline(cropBuffer, itemType).toBuffer();
      console.log('[generate] enhanced buffer size (bytes):', enhancedBuffer.length);
    } catch (sharpErr) {
      console.error('[generate] Sharp enhancement failed, using uncropped buffer:', sharpErr);
      enhancedBuffer = cropBuffer;
    }

    // STEP D: second vision call for dainty items only
    let extraDetail = '';
    if (itemType === 'dainty') {
      try {
        const daintyB64 = enhancedBuffer.toString('base64');
        const daintyDataUrl = `data:image/png;base64,${daintyB64}`;

        console.log('[generate] calling detail vision for dainty item...');
        const detailCompletion = await openai.chat.completions.create({
          model: 'gpt-4.1-mini',
          messages: [
            {
              role: 'system',
              content:
                "You are a luxury jewellery photographer's assistant. Describe this jewellery/accessory in extreme microscopic detail. " +
                'Include: exact metal type and finish, stone cuts and colors, chain link style, clasp type, engravings, texture, proportions. ' +
                'Be extremely precise.',
            },
            {
              role: 'user',
              content: [
                {
                  type: 'image_url',
                  image_url: {
                    url: daintyDataUrl,
                  },
                },
              ],
            },
          ],
        });

        extraDetail = detailCompletion.choices?.[0]?.message?.content?.trim() || '';
        console.log('[generate] extraDetail length:', extraDetail.length);
      } catch (detailErr) {
        console.error('[generate] Second vision call for dainty item failed:', detailErr);
        extraDetail = '';
      }
    }

    // STEP E: build generation prompt
    let prompt;
    if (itemType === 'dainty') {
      const baseLabel = label || 'jewellery item';
      prompt = [
        `The cropped image shows ONLY a ${baseLabel}.`,
        `Reproduce this exact ${baseLabel} as a luxury macro product shot.`,
        color ? `The exact color is: ${color}. Do NOT change the color.` : '',
        extraDetail
          ? `Detailed description: ${extraDetail}.`
          : description
          ? `Description: ${description}.`
          : '',
        material ? `Material: ${material}. Preserve this exactly.` : '',
        finish_and_shine ? `Surface finish: ${finish_and_shine}.` : '',
        hardware_details ? `Hardware details: ${hardware_details}.` : '',
        brand_or_logo ? `Brand or logo: ${brand_or_logo}.` : '',
        accessory_type_details
          ? `Jewellery/accessory type details: ${accessory_type_details}.`
          : '',
        'STRICT RULES:',
        '- Reproduce ONLY what you see in the crop. Do NOT invent details.',
        '- Do NOT change the color, shape, or style.',
        '- Do NOT add patterns, stones, or details not visible in the crop.',
        '- Do NOT generate any other jewellery item type.',
        '- No person, no hands, no model, no mannequin.',
        '- No other items in frame.',
        '- Pure white background only.',
        '- Macro jewellery photography lighting.',
        '- Subtle natural sparkle and reflection on metal/stones.',
        '- Extreme sharpness and clarity on all fine details.',
        '- Commercial luxury jewellery product photography.',
      ]
        .filter(Boolean)
        .join('\n');
    } else {
      const baseLabel = label || 'item';
      if (itemType === 'clothing') {
        prompt = [
          `The cropped image shows ONLY a ${baseLabel}.`,
          `Reproduce this exact garment as a clean studio product shot.`,
          color ? `Exact color: ${color}. Do NOT change the color.` : '',
          description ? `Overview: ${description}.` : '',
          material ? `Material/fabric: ${material}. Preserve texture exactly.` : '',
          texture_details ? `Texture: ${texture_details}.` : '',
          pattern ? `Pattern: ${pattern}. Reproduce the exact pattern.` : '',
          hardware_details ? `Hardware/trims: ${hardware_details}.` : '',
          brand_or_logo ? `Brand or logo placement: ${brand_or_logo}.` : '',
          closure_or_fastening ? `Closure: ${closure_or_fastening}.` : '',
          accessory_type_details
            ? `Relevant accessory details (e.g. belt, strap, trim): ${accessory_type_details}.`
            : '',
          strap_or_band_style ? `Any strap or band style: ${strap_or_band_style}.` : '',
          finish_and_shine ? `Surface finish / sheen: ${finish_and_shine}.` : '',
          'STRICT RULES:',
          '- Reproduce ONLY what you see in the crop. Do NOT invent details.',
          '- Do NOT change the color, cut, or silhouette.',
          '- Do NOT add or remove design elements not visible in the crop.',
          '- No person, no model, no mannequin, no hanger.',
          '- No other items in frame.',
          '- Pure white background only.',
          '- Flat lay or ghost mannequin style presentation.',
          '- Even studio lighting, no harsh shadows.',
          '- Commercial fashion e-commerce product photography.',
        ]
          .filter(Boolean)
          .join('\n');
      } else if (itemType === 'footwear') {
        prompt = [
          `The cropped image shows ONLY a ${baseLabel}.`,
          `Reproduce this exact footwear as a clean studio product shot.`,
          color ? `Exact color: ${color}. Do NOT change the color.` : '',
          description ? `Overview: ${description}.` : '',
          material ? `Material: ${material}.` : '',
          texture_details ? `Texture: ${texture_details}.` : '',
          hardware_details ? `Hardware details: ${hardware_details}.` : '',
          closure_or_fastening ? `Closure: ${closure_or_fastening}.` : '',
           brand_or_logo ? `Branding or logo details: ${brand_or_logo}.` : '',
           accessory_type_details
            ? `Footwear subtype details (e.g. sneaker, heel, boot): ${accessory_type_details}.`
            : '',
          finish_and_shine ? `Surface finish / shine: ${finish_and_shine}.` : '',
          'STRICT RULES:',
          '- Reproduce ONLY what you see in the crop. Do NOT invent details.',
          '- Do NOT change the color, sole, or silhouette.',
          '- Show the shoe at a 3/4 angle, slightly elevated.',
          '- No person, no foot, no model.',
          '- No other items in frame.',
          '- Pure white background only.',
          '- Sharp focus on texture and material details.',
          '- Commercial footwear e-commerce product photography.',
        ]
          .filter(Boolean)
          .join('\n');
      } else if (itemType === 'accessory') {
        prompt = [
          `The cropped image shows ONLY a ${baseLabel}.`,
          `Reproduce this exact accessory as a clean studio product shot.`,
          color ? `Exact color: ${color}. Do NOT change the color.` : '',
          description ? `Overview: ${description}.` : '',
          material ? `Material: ${material}.` : '',
          texture_details ? `Texture: ${texture_details}.` : '',
          hardware_details ? `Hardware/trims: ${hardware_details}.` : '',
          strap_or_band_style ? `Strap style: ${strap_or_band_style}.` : '',
          closure_or_fastening ? `Closure: ${closure_or_fastening}.` : '',
          brand_or_logo ? `Brand or logo details: ${brand_or_logo}.` : '',
          accessory_type_details
            ? `Accessory type details (bag style, hat shape, belt style, etc.): ${accessory_type_details}.`
            : '',
          finish_and_shine ? `Surface finish / sheen: ${finish_and_shine}.` : '',
          'STRICT RULES:',
          '- Reproduce ONLY what you see in the crop. Do NOT invent details.',
          '- Do NOT change the color, shape, or hardware.',
          '- No person, no model, no mannequin.',
          '- No other items in frame.',
          '- Pure white background only.',
          '- Even studio lighting, subtle shadows for depth.',
          '- Commercial fashion accessory product photography.',
        ]
          .filter(Boolean)
          .join('\n');
      } else {
        // Fallback: treat as generic clothing-style product
        prompt = [
          `The cropped image shows ONLY a ${baseLabel}.`,
          `Reproduce this exact item as a clean studio product shot.`,
          color ? `Exact color: ${color}. Do NOT change the color.` : '',
          description ? `Overview: ${description}.` : '',
          material ? `Material: ${material}.` : '',
          texture_details ? `Texture: ${texture_details}.` : '',
          pattern ? `Pattern: ${pattern}.` : '',
          hardware_details ? `Hardware / construction details: ${hardware_details}.` : '',
          brand_or_logo ? `Brand or logo details: ${brand_or_logo}.` : '',
          accessory_type_details
            ? `Item type / subtype details: ${accessory_type_details}.`
            : '',
          strap_or_band_style ? `Strap / band style (if present): ${strap_or_band_style}.` : '',
          finish_and_shine ? `Surface finish / sheen: ${finish_and_shine}.` : '',
          'STRICT RULES:',
          '- Reproduce ONLY what you see in the crop. Do NOT invent details.',
          '- Do NOT change the color, silhouette, or key design.',
          '- No person, no model, no mannequin.',
          '- No other items in frame.',
          '- Pure white background only.',
          '- Even studio lighting.',
          '- Commercial product photography.',
        ]
          .filter(Boolean)
          .join('\n');
      }
    }
    console.log('[generate] final prompt snippet:', prompt.slice(0, 120), '...');

    // STEP F: call gpt-image-1 to generate a product image
    let imageBase64Out = null;
    try {
      // First, prefer using the Images Edits API with gpt-image-1
      console.log('[generate] calling openai.images.edit with gpt-image-1...');

      // Write the enhanced crop buffer to a temp PNG file
      const tmpPath = path.join(
        os.tmpdir(),
        `item-${itemId || 'item'}-${Date.now()}.png`
      );
      fs.writeFileSync(tmpPath, enhancedBuffer);

      try {
        const editResponse = await openai.images.edit({
          model: 'gpt-image-1',
          image: fs.createReadStream(tmpPath),
          prompt,
          size: '1024x1024',
          n: 1,
        });

        const imageData = editResponse.data?.[0];
        console.log(
          '[generate] images.edit first item keys:',
          imageData && Object.keys(imageData)
        );

        let resultBase64 =
          imageData?.b64_json ||
          (imageData?.url ? await fetchUrlAsBase64(imageData.url) : null);

        if (!resultBase64) {
          throw new Error('No image data returned from images.edit');
        }

        imageBase64Out = resultBase64;
      } finally {
        // Always try to clean up the temp file
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
      }
    } catch (imgErr) {
      // If the edits API rejects gpt-image-1 (e.g. model restriction),
      // gracefully fall back to text-only generation.
      console.error('[generate] images.edit failed, falling back to images.generate:', imgErr);

      try {
        console.log('[generate] calling openai.images.generate with gpt-image-1...');

        const genResponse = await openai.images.generate({
          model: 'gpt-image-1',
          prompt,
          size: '1024x1024',
          n: 1,
        });

        const first = genResponse.data?.[0];
        console.log(
          '[generate] images.generate first item keys:',
          first && Object.keys(first)
        );

        if (first?.b64_json) {
          imageBase64Out = first.b64_json;
        } else if (first?.url) {
          imageBase64Out = await fetchUrlAsBase64(first.url);
        }
      } catch (fallbackErr) {
        console.error('[generate] Image generation (fallback) failed:', fallbackErr);
        return res.status(500).json({
          error: 'Image generation failed. Please try again.',
        });
      }
    }

    if (!imageBase64Out) {
      return res
        .status(500)
        .json({ error: 'Image generation failed. No image was returned by the model.' });
    }

    return res.json({
      itemId,
      imageBase64: imageBase64Out,
    });
  } catch (err) {
    console.error('Error in /api/generate:', err);
    return res
      .status(500)
      .json({ error: err.message || 'Something went wrong while generating this image.' });
  }
});

app.listen(PORT, () => {
  console.log(`Backend server listening on http://localhost:${PORT}`);
});

