import React, { useCallback, useEffect, useMemo, useState } from 'react';
import './App.css';

// Backend base URL:
// - In development, defaults to localhost:3001.
// - In production, set REACT_APP_API_BASE (e.g. "https://your-backend.com").
const API_BASE = process.env.REACT_APP_API_BASE || 'http://localhost:3001';

function App() {
  const [imageFile, setImageFile] = useState(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [items, setItems] = useState([]);
  const [detecting, setDetecting] = useState(false);
  const [error, setError] = useState('');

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

  const generateImageForItem = useCallback(
    async (targetId) => {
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

        if (!imageDataUrl) {
          throw new Error('Missing original reference photo for this item.');
        }

        const [, base64] = imageDataUrl.split(',');
        if (!base64) {
          throw new Error('Could not read the original photo data for image generation.');
        }

        const resp = await fetch(`${API_BASE}/api/generate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            itemId: item.id,
            category: item.category,
            label: item.label,
            color: item.color,
            description: item.description,
            material: item.material,
            texture_details: item.texture_details,
            pattern: item.pattern,
            hardware_details: item.hardware_details,
            brand_or_logo: item.brand_or_logo,
            accessory_type_details: item.accessory_type_details,
            closure_or_fastening: item.closure_or_fastening,
            strap_or_band_style: item.strap_or_band_style,
            finish_and_shine: item.finish_and_shine,
            boundingBox: item.boundingBox,
            imageBase64: base64,
          }),
        });

        if (!resp.ok) {
          const data = await resp.json().catch(() => ({}));
          throw new Error(data.error || `Image generation failed (${resp.status})`);
        }

        const data = await resp.json();
        const imageBase64Out = data.imageBase64;
        if (!imageBase64Out) {
          throw new Error('Image generation failed. No image was returned by the server.');
        }

        const imageUrl =
          imageBase64Out.startsWith('http') || imageBase64Out.startsWith('data:')
            ? imageBase64Out
            : `data:image/png;base64,${imageBase64Out}`;

        setItems((prev) =>
          prev.map((i) =>
            i.id === targetId ? { ...i, imageUrl, generating: false } : i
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
    [items, imageDataUrl]
  );

  const detectItems = useCallback(async () => {
    if (!hasImage || detecting) return;

    setError('');
    setDetecting(true);
    setItems([]);

    try {
      const formData = new FormData();
      formData.append('image', imageFile);

      const resp = await fetch(`${API_BASE}/api/analyze`, {
        method: 'POST',
        body: formData,
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `Analyze failed (${resp.status})`);
      }

      const data = await resp.json();
      const rawItems = Array.isArray(data.items) ? data.items : [];
      if (!rawItems.length) {
        throw new Error('No wearable items detected in this photo.');
      }

      const normalized = rawItems.map((item, index) => ({
        id: item.id || `item-${index + 1}`,
        label: item.label || 'Unnamed item',
        category: item.category || 'other',
        color: item.color || 'unspecified',
        description: item.description || '',
        material: item.material || '',
        texture_details: item.texture_details || '',
        pattern: item.pattern || '',
        hardware_details: item.hardware_details || '',
        brand_or_logo: item.brand_or_logo || '',
        accessory_type_details: item.accessory_type_details || '',
        closure_or_fastening: item.closure_or_fastening || '',
        strap_or_band_style: item.strap_or_band_style || '',
        finish_and_shine: item.finish_and_shine || '',
        boundingBox: item.boundingBox || null,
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
  }, [hasImage, detecting, imageFile]);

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

  const disabledAnalyze = !hasImage || detecting;

  return (
    <div className="app-root">
      <div className="app-shell">
        <header className="app-header">
          <div className="brand">
            <div className="brand-mark" />
            <div className="brand-text">
              <h1 className="brand-title">Fashion Digitizer</h1>
              <p className="brand-subtitle">Turn outfit photos into product shots—free AI fashion digitization for clothing, jewellery, shoes &amp; accessories.</p>
            </div>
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
                disabled={!items.length}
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
                        disabled={item.generating}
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
          <span>Free AI outfit-to-product tool. Runs in your browser.</span>
          <span className="dot" />
          <span>Powered by OpenAI.</span>
          <span className="dot" />
          <span>Fashion digitizer for e-commerce product photography.</span>
        </footer>

        <section className="seo-faq" aria-label="Frequently asked questions">
          <h2 className="seo-faq-title">Fashion Digitizer – FAQ</h2>
          <div className="seo-faq-list">
            <div className="seo-faq-item">
              <h3>What is Fashion Digitizer?</h3>
              <p>Fashion Digitizer is a free AI tool that turns one outfit photo into multiple professional product shots. Upload a photo; the app detects each item (clothing, jewellery, shoes, bags) and generates studio-style images for e-commerce and catalogs.</p>
            </div>
            <div className="seo-faq-item">
              <h3>How do I turn an outfit photo into product shots?</h3>
              <p>Upload a full-body or half-body outfit photo, click Analyze outfit, then Generate image on each detected item. You get downloadable product shots for every piece.</p>
            </div>
            <div className="seo-faq-item">
              <h3>Is Fashion Digitizer free?</h3>
              <p>Yes. Fashion Digitizer is a free web app. Upload a photo and the AI generates product-style images for each detected item.</p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

export default App;
