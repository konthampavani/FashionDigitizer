import React, { useCallback, useEffect, useMemo, useState } from 'react';
import './App.css';

const GPT_MODEL = 'gpt-4.1-mini';
const IMAGE_MODEL = 'dall-e-3';

function App() {
  const [apiKey, setApiKey] = useState('');
  const [imageFile, setImageFile] = useState(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [items, setItems] = useState([]);
  const [detecting, setDetecting] = useState(false);
  const [error, setError] = useState('');

  const apiKeySet = useMemo(() => apiKey.trim().length > 0, [apiKey]);
  const hasImage = useMemo(() => !!imageFile && !!imageDataUrl, [imageFile, imageDataUrl]);

  useEffect(() => {
    return () => {
      if (imagePreviewUrl) {
        URL.revokeObjectURL(imagePreviewUrl);
      }
    };
  }, [imagePreviewUrl]);

  const handleFileChange = useCallback((event) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    setError('');
    setItems([]);
    setImageFile(file);

    const objectUrl = URL.createObjectURL(file);
    setImagePreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return objectUrl;
    });

    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        setImageDataUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  }, []);

  const handleClearImage = useCallback(() => {
    setImageFile(null);
    setImagePreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return '';
    });
    setImageDataUrl('');
    setItems([]);
    setError('');
  }, []);

  const callOpenAI = useCallback(
    async (path, body) => {
      const response = await fetch(`https://api.openai.com/v1/${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        let message = `OpenAI request failed (${response.status})`;
        try {
          const data = await response.json();
          if (data?.error?.message) {
            message = data.error.message;
          }
        } catch {
          // ignore
        }
        throw new Error(message);
      }

      return response.json();
    },
    [apiKey]
  );

  const detectItems = useCallback(async () => {
    if (!apiKeySet || !hasImage || detecting) return;

    setError('');
    setDetecting(true);
    setItems([]);

    try {
      const systemPrompt =
        'You are a fashion digitizer. Given a photo of a person wearing clothes and accessories, ' +
        'you must identify each distinct wearable product and return a clean JSON list. ' +
        'Each product represents something that could be sold separately on an ecommerce site. ' +
        'For each item, provide: "id" (short slug), "label" (human readable name), "category" ' +
        '(one of: "top", "bottom", "dress", "outerwear", "shoes", "bag", "jewellery", "accessory", "other"), ' +
        '"color" (concise like "black", "off‑white", "navy blue"), and "description" (short styling note). ' +
        'Respond ONLY with valid JSON of the form {"items":[...]} and no additional text.';

      const userText =
        'Detect every distinct fashion item (clothing, shoes, jewellery, bags, accessories) worn in this photo. ' +
        'Do not include body parts or background. Keep items granular but not microscopic (e.g. do not list each button).';

      const visionBody = {
        model: GPT_MODEL,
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
                  url: imageDataUrl,
                },
              },
            ],
          },
        ],
      };

      const data = await callOpenAI('chat/completions', visionBody);
      const content = data?.choices?.[0]?.message?.content ?? '';

      let parsed;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw new Error('Could not parse AI response. Try again with a clearer photo.');
      }

      const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
      if (!rawItems.length) {
        throw new Error('No wearable items detected in this photo.');
      }

      const normalized = rawItems.map((item, index) => ({
        id: item.id || `item-${index + 1}`,
        label: item.label || 'Unnamed item',
        category: item.category || 'other',
        color: item.color || 'unspecified',
        description: item.description || '',
        imageUrl: null,
        generating: false,
        error: '',
      }));

      setItems(normalized);
    } catch (e) {
      setError(e.message || 'Something went wrong while analyzing the photo.');
    } finally {
      setDetecting(false);
    }
  }, [apiKeySet, hasImage, detecting, imageDataUrl, callOpenAI]);

  const generateImageForItem = useCallback(
    async (targetId) => {
      if (!apiKeySet) return;

      setItems((prev) =>
        prev.map((item) =>
          item.id === targetId
            ? { ...item, generating: true, error: '' }
            : item
        )
      );

      try {
        const item = items.find((i) => i.id === targetId);
        if (!item) return;

        const prompt = [
          'Ultra-high-quality ecommerce studio product photo on pure white background,',
          'no model, no mannequin, no props, centered, evenly lit, shot for a fashion catalog.',
          `Product: ${item.color} ${item.label}.`,
          item.description ? `Styling notes: ${item.description}.` : '',
        ]
          .filter(Boolean)
          .join(' ');

        const body = {
          model: IMAGE_MODEL,
          prompt,
          size: '1024x1024',
          n: 1,
          quality: 'hd',
        };

        const data = await callOpenAI('images/generations', body);
        const url = data?.data?.[0]?.url;
        if (!url) {
          throw new Error('Image generation failed. No image URL returned.');
        }

        setItems((prev) =>
          prev.map((i) =>
            i.id === targetId ? { ...i, imageUrl: url, generating: false } : i
          )
        );
      } catch (e) {
        setItems((prev) =>
          prev.map((i) =>
            i.id === targetId
              ? {
                  ...i,
                  generating: false,
                  error:
                    e.message || 'Something went wrong while generating this image.',
                }
              : i
          )
        );
      }
    },
    [apiKeySet, items, callOpenAI]
  );

  const generateImagesForAll = useCallback(() => {
    items.forEach((item) => {
      if (!item.imageUrl && !item.generating) {
        generateImageForItem(item.id);
      }
    });
  }, [items, generateImageForItem]);

  const handleDeleteItem = useCallback((id) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const handleDownloadImage = useCallback((url, filename) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || 'product.png';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, []);

  const disabledAnalyze = !apiKeySet || !hasImage || detecting;

  return (
    <div className="app-root">
      <div className="app-shell">
        <header className="app-header">
          <div className="brand">
            <div className="brand-mark" />
            <div className="brand-text">
              <span className="brand-title">Fashion Digitizer</span>
              <span className="brand-subtitle">Turn outfits into products</span>
            </div>
          </div>

          <div className="api-key-group">
            <label className="field-label" htmlFor="api-key">
              OpenAI API key
            </label>
            <input
              id="api-key"
              type="password"
              className="input api-key-input"
              placeholder="sk-..."
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            {!apiKeySet && (
              <span className="hint">
                Your key is only stored in this browser session.
              </span>
            )}
          </div>
        </header>

        <main className="app-main">
          <section className="panel panel-upload">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">1 · Outfit photo</h2>
                <p className="panel-subtitle">
                  Upload a full-body or half-body shot. The app will detect each
                  wearable item.
                </p>
              </div>
              {hasImage && (
                <button
                  type="button"
                  className="ghost-button"
                  onClick={handleClearImage}
                >
                  Clear
                </button>
              )}
            </div>

            <label
              className={`upload-dropzone ${hasImage ? 'upload-dropzone--has-image' : ''}`}
            >
              <input
                type="file"
                accept="image/*"
                onChange={handleFileChange}
                className="upload-input"
              />

              {!hasImage && (
                <div className="upload-empty">
                  <div className="upload-icon">＋</div>
                  <div className="upload-text-main">Drop an image or click to upload</div>
                  <div className="upload-text-sub">
                    JPG or PNG, up to a few MB. No upload leaves your browser
                    except to OpenAI.
                  </div>
                </div>
              )}

              {hasImage && imagePreviewUrl && (
                <div className="upload-preview">
                  <img
                    src={imagePreviewUrl}
                    alt="Uploaded outfit"
                    className="upload-preview-image"
                  />
                </div>
              )}
            </label>

            <div className="panel-actions">
              <button
                type="button"
                className="primary-button"
                disabled={disabledAnalyze}
                onClick={detectItems}
              >
                {detecting ? 'Analyzing…' : 'Analyze outfit'}
              </button>
              {!apiKeySet && (
                <span className="pill pill-warning">
                  Add your OpenAI key to start
                </span>
              )}
            </div>
          </section>

          <section className="panel panel-results">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">2 · Digitized products</h2>
                <p className="panel-subtitle">
                  Studio-style shots generated with GPT‑4o vision + DALL·E 3.
                </p>
              </div>
              <div className="panel-header-actions">
                <span className="panel-count">
                  {items.length} {items.length === 1 ? 'item' : 'items'}
                </span>
                <button
                  type="button"
                  className="ghost-button"
                  disabled={!items.length || !apiKeySet}
                  onClick={generateImagesForAll}
                >
                  Generate all images
                </button>
              </div>
            </div>

            {error && <div className="error-banner">{error}</div>}

            {!items.length && !error && (
              <div className="empty-state">
                <div className="empty-pill">No products yet</div>
                <div className="empty-text-main">
                  Analyze an outfit to see each piece as a shoppable product card.
                </div>
                <div className="empty-text-sub">
                  Tops, bottoms, dresses, outerwear, shoes, bags, jewellery and more.
                </div>
              </div>
            )}

            {items.length > 0 && (
              <div className="grid">
                {items.map((item) => (
                  <article key={item.id} className="card">
                    <div className="card-image-wrap">
                      {item.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt={item.label}
                          className="card-image"
                        />
                      ) : (
                        <div className="card-image-placeholder">
                          <span className="card-image-placeholder-icon">
                            {item.generating ? '⏳' : 'AI'}
                          </span>
                          <span className="card-image-placeholder-text">
                            {item.generating
                              ? 'Generating product shot…'
                              : 'No image yet'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="card-body">
                      <div className="card-label-row">
                        <h3 className="card-title">{item.label}</h3>
                        <span className={`chip chip-${item.category || 'other'}`}>
                          {item.category || 'other'}
                        </span>
                      </div>
                      <div className="card-meta">
                        <span className="meta-label">Color</span>
                        <span className="meta-value">{item.color}</span>
                      </div>
                      {item.description && (
                        <p className="card-description">{item.description}</p>
                      )}
                    </div>

                    {item.error && (
                      <div className="card-error">{item.error}</div>
                    )}

                    <div className="card-footer">
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={item.generating || !apiKeySet}
                        onClick={() => generateImageForItem(item.id)}
                      >
                        {item.generating
                          ? 'Generating…'
                          : item.imageUrl
                          ? 'Regenerate'
                          : 'Generate image'}
                      </button>
                      <button
                        type="button"
                        className="ghost-button ghost-button-danger"
                        onClick={() => handleDeleteItem(item.id)}
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        className="ghost-button"
                        disabled={!item.imageUrl}
                        onClick={() =>
                          item.imageUrl &&
                          handleDownloadImage(
                            item.imageUrl,
                            `${item.id || 'product'}.png`
                          )
                        }
                      >
                        Download
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </main>

        <footer className="app-footer">
          <span>Runs fully in your browser.</span>
          <span className="dot" />
          <span>Powered by OpenAI.</span>
        </footer>
      </div>
    </div>
  );
}

export default App;
