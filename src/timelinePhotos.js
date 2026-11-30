import { useState, useRef } from 'react';
import { supabase } from './supabaseClient';

// Shared multi-photo support for client and house timeline entries.
// Photos live in the public "timeline-photos" storage bucket.
// Each entry stores every photo in photo_urls (a list). client_timeline also
// keeps the first photo in photo_url so older screens keep working.

export const MAX_TIMELINE_PHOTOS = 10;

// Every photo on an entry, in order, without duplicates.
// `extras` = extra photo links pulled from imported Sobriety Hub notes.
export function entryPhotoList(entry, extras = []) {
  const list = [
    entry?.photo_url,
    ...(Array.isArray(entry?.photo_urls) ? entry.photo_urls : []),
    ...(extras || []),
  ].filter(Boolean);
  return [...new Set(list)];
}

// Uploads each picked photo into timeline-photos/<folder>/ and returns the
// public links. Throws on the first failed upload.
export async function uploadTimelinePhotos(folder, photos) {
  const urls = [];
  const stamp = Date.now();
  for (let i = 0; i < (photos || []).length; i++) {
    const file = photos[i].file;
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const path = `${folder}/${stamp}-${i}.${ext}`;
    const { error } = await supabase.storage.from('timeline-photos').upload(path, file, { upsert: true });
    if (error) throw new Error(error.message);
    const { data } = supabase.storage.from('timeline-photos').getPublicUrl(path);
    urls.push(data.publicUrl);
  }
  return urls;
}

// Photo picker used on the "Add entry" forms.
// photos = [{ file, preview }]
export function TimelinePhotoPicker({ photos, onChange, labelStyle }) {
  const inputRef = useRef(null);
  const list = photos || [];
  const remaining = MAX_TIMELINE_PHOTOS - list.length;

  const addFiles = (fileList) => {
    const files = Array.from(fileList || []).filter(f => f.type.startsWith('image/')).slice(0, remaining);
    if (files.length === 0) return;
    Promise.all(files.map(file => new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = ev => resolve({ file, preview: ev.target.result });
      reader.readAsDataURL(file);
    }))).then(added => onChange([...list, ...added]));
  };

  return (
    <div style={{ marginBottom: '12px' }}>
      <label style={labelStyle}>Photos (optional{list.length ? ` — ${list.length} of ${MAX_TIMELINE_PHOTOS}` : ''})</label>
      {remaining > 0 && (
        <button type="button" onClick={() => inputRef.current?.click()}
          style={{ width: '100%', padding: '10px', borderRadius: '8px', border: '2px dashed #b8b8bf', background: '#f7f7f9', color: '#52525b', fontSize: '14px', cursor: 'pointer', marginBottom: list.length ? '8px' : 0 }}>
          📷 {list.length ? 'Add more photos' : 'Add photos'}
        </button>
      )}
      <input ref={inputRef} type="file" accept="image/*" multiple style={{ display: 'none' }}
        onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
      {list.length > 0 && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {list.map((p, i) => (
            <div key={i} style={{ position: 'relative' }}>
              <img src={p.preview} alt="" style={{ width: '84px', height: '84px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #b8b8bf', display: 'block' }} />
              <button type="button" onClick={() => onChange(list.filter((_, j) => j !== i))}
                style={{ position: 'absolute', top: 3, right: 3, background: '#b22222', border: 'none', color: '#ffffff', borderRadius: '50%', width: 20, height: 20, cursor: 'pointer', fontSize: '12px', fontWeight: '700', lineHeight: '20px', padding: 0 }}>×</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Thumbnails of an entry's photos. Click one to see it full size.
// Pass onOpen to use the page's own lightbox; otherwise this one opens its own.
export function TimelinePhotoStrip({ urls, onOpen, size = 120 }) {
  const [open, setOpen] = useState(null);
  if (!urls || urls.length === 0) return null;
  const show = onOpen || setOpen;
  return (
    <>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '8px' }}>
        {urls.map(u => (
          <img key={u} src={u} alt="" onClick={() => show(u)}
            style={{ width: `${size}px`, height: `${size}px`, objectFit: 'cover', borderRadius: '8px', border: '1px solid #b8b8bf', cursor: 'pointer' }} />
        ))}
      </div>
      {!onOpen && open && (
        <div onClick={() => setOpen(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', cursor: 'zoom-out' }}>
          <img src={open} alt="" style={{ maxWidth: '100%', maxHeight: '90vh', borderRadius: '10px', objectFit: 'contain' }} />
        </div>
      )}
    </>
  );
}