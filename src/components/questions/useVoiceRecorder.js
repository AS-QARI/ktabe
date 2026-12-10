import { useCallback, useEffect, useRef, useState } from 'react';

// Safari يسجّل mp4 فقط، وكروم/فايرفوكس webm.
const MIME_CANDIDATES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];

const RECOGNITION_ERRORS = {
  'not-allowed': 'لم يُسمح بالتفريغ الصوتي — التسجيل مستمر، واكتب الإجابة لاحقًا.',
  'service-not-allowed': 'التفريغ غير متاح هنا — التسجيل مستمر، وتقدر تستخدم ميكروفون الكيبورد.',
  'audio-capture': 'تعذّر على التفريغ الوصول للميكروفون — التسجيل مستمر.',
  network: 'التفريغ يحتاج إنترنت — التسجيل مستمر.',
  'language-not-supported': 'التفريغ العربي غير متاح هنا — التسجيل مستمر.',
};

function pickMime() {
  if (!window.MediaRecorder?.isTypeSupported) return '';
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
}

export function recorderSupported() {
  return Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
}

export function transcriptionSupported() {
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition) && window.isSecureContext;
}

/**
 * تسجيل صوت (MediaRecorder) مع تفريغ مباشر (SpeechRecognition) في الوقت نفسه.
 * التسجيل هو الأصل: لو فشل التفريغ يستمر التسجيل ويُحفظ.
 * stop() يعيد { audio: ArrayBuffer, mime, durationMs, transcript }.
 */
export function useVoiceRecorder() {
  const [status, setStatus] = useState('idle'); // idle | starting | recording | stopping
  const [elapsedMs, setElapsedMs] = useState(0);
  const [liveText, setLiveText] = useState('');
  const [error, setError] = useState('');
  const [transcriptNote, setTranscriptNote] = useState('');

  const session = useRef(null);

  const renderLive = (s) => {
    setLiveText([...s.committed, s.sessionText, s.interim].filter(Boolean).join(' '));
  };

  const startRecognition = (s) => {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition || !window.isSecureContext || s.recognitionBroken) return;
    const recognition = new Recognition();
    recognition.lang = 'ar-SA';
    recognition.continuous = true;
    recognition.interimResults = true;
    // Safari يعيد إرسال كل نتائج الجلسة في كل حدث، فنعيد بناء النص من الصفر بدل الإلحاق.
    const finals = new Map();
    recognition.onresult = (event) => {
      const pending = [];
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result.isFinal) finals.set(i, result[0].transcript.trim());
        else pending.push(result[0].transcript.trim());
      }
      s.sessionText = [...finals.values()].filter(Boolean).join(' ');
      s.interim = pending.filter(Boolean).join(' ');
      renderLive(s);
    };
    recognition.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      s.recognitionBroken = true;
      setTranscriptNote(RECOGNITION_ERRORS[event.error] || 'توقف التفريغ — التسجيل مستمر.');
    };
    recognition.onend = () => {
      // ما زال معلّقًا عند الإيقاف يُعتبر نهائيًا، وإلا يضيع آخر كلام قيل.
      const text = [s.sessionText, s.interim].filter(Boolean).join(' ');
      if (text) s.committed.push(text);
      s.sessionText = '';
      s.interim = '';
      s.recognition = null;
      renderLive(s);
      // Safari يوقف التعرف بعد أي صمت، فنعيد تشغيله ما دام التسجيل مستمرًا.
      if (s.active && !s.recognitionBroken) {
        try {
          startRecognition(s);
        } catch {
          s.recognitionBroken = true;
          setTranscriptNote('توقف التفريغ — التسجيل مستمر.');
        }
      }
      if (!s.recognition) s.recognitionEnded?.();
    };
    s.recognition = recognition;
    recognition.start();
  };

  const releaseStream = (s) => {
    s.stream?.getTracks().forEach((track) => track.stop());
    clearInterval(s.timer);
  };

  const start = useCallback(async () => {
    if (session.current) return;
    setError('');
    setTranscriptNote('');
    setLiveText('');
    setElapsedMs(0);
    setStatus('starting');
    const s = {
      active: true,
      committed: [],
      sessionText: '',
      interim: '',
      recognition: null,
      recognitionBroken: !transcriptionSupported(),
      chunks: [],
    };
    session.current = s;
    if (s.recognitionBroken) {
      setTranscriptNote('التفريغ غير متاح في هذا المتصفح — التسجيل يعمل، وتقدر تكتب الإجابة.');
    } else {
      // نبدأ التفريغ داخل نقرة المستخدم نفسها: Safari يرفضه بعد انتظار إذن الميكروفون.
      try {
        startRecognition(s);
      } catch {
        s.recognitionBroken = true;
        setTranscriptNote('تعذّر بدء التفريغ — التسجيل مستمر.');
      }
    }
    try {
      s.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (session.current !== s) {
        releaseStream(s);
        return;
      }
      s.mime = pickMime();
      s.recorder = new MediaRecorder(s.stream, s.mime ? { mimeType: s.mime } : undefined);
      s.recorder.ondataavailable = (event) => {
        if (event.data?.size) s.chunks.push(event.data);
      };
      s.recorder.start(1000);
      s.startedAt = performance.now();
      s.timer = setInterval(() => setElapsedMs(performance.now() - s.startedAt), 250);
      setStatus('recording');
    } catch (err) {
      s.active = false;
      s.recognition?.abort();
      releaseStream(s);
      session.current = null;
      setStatus('idle');
      setError(
        err?.name === 'NotAllowedError'
          ? 'لم يُسمح بالميكروفون. فعّله من إعدادات Safari لهذا الموقع ثم حاول مجددًا.'
          : 'تعذّر تشغيل الميكروفون. حاول مجددًا.'
      );
    }
  }, []);

  const stop = useCallback(async () => {
    const s = session.current;
    if (!s?.recorder) return null;
    setStatus('stopping');
    s.active = false;
    const durationMs = Math.round(performance.now() - s.startedAt);

    const recognitionDone = new Promise((resolve) => {
      if (!s.recognition) return resolve();
      s.recognitionEnded = resolve;
      // لا ننتظر للأبد إن لم يصل حدث الانتهاء.
      setTimeout(resolve, 2500);
      try { s.recognition.stop(); } catch { resolve(); }
    });
    const recorderDone = new Promise((resolve) => {
      s.recorder.onstop = resolve;
      s.recorder.stop();
    });
    await Promise.all([recognitionDone, recorderDone]);
    releaseStream(s);
    session.current = null;

    const type = s.recorder.mimeType || s.mime || 'audio/mp4';
    const blob = new Blob(s.chunks, { type });
    const transcript = s.committed.join(' ').replace(/\s+/g, ' ').trim();
    setStatus('idle');
    setElapsedMs(0);
    setLiveText('');
    return { audio: await blob.arrayBuffer(), mime: type, durationMs, transcript };
  }, []);

  const cancel = useCallback(() => {
    const s = session.current;
    if (!s) return;
    s.active = false;
    session.current = null;
    try { s.recognition?.abort(); } catch { /* انتهى أصلًا */ }
    if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop();
    releaseStream(s);
    setStatus('idle');
    setElapsedMs(0);
    setLiveText('');
  }, []);

  useEffect(() => cancel, [cancel]);

  return { status, elapsedMs, liveText, error, transcriptNote, start, stop, cancel };
}
