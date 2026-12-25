"use client";

import { useEffect, useRef, useState } from "react";

interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void;
  onend: () => void;
  onerror: (event: { error: string }) => void;
  start(): void;
  stop(): void;
}

/** Speech in and out using the browser's own engines, so audio needs no extra service or key from us. */
export function useVoice(onFinal: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState("");
  const recognition = useRef<Recognition | null>(null);
  const callback = useRef(onFinal);
  callback.current = onFinal;

  useEffect(() => {
    const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
    const Engine = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Engine) return;
    const engine = new Engine();
    engine.lang = "en-IN"; // also transcribes everyday Hinglish
    engine.interimResults = false;
    engine.onresult = (event) => {
      const text = event.results[0]?.[0]?.transcript.trim();
      if (text) callback.current(text);
    };
    engine.onend = () => setListening(false);
    engine.onerror = (event) => {
      setListening(false);
      if (event.error === "not-allowed") setError("Allow microphone access to order by voice.");
      else if (event.error !== "aborted" && event.error !== "no-speech") setError("Voice input failed. Please type instead.");
    };
    recognition.current = engine;
    setSupported(true);
    return () => engine.stop();
  }, []);

  return {
    supported, listening, speaking, error,
    toggleListening() {
      setError("");
      window.speechSynthesis?.cancel(); // do not transcribe Genie's own voice
      if (listening) recognition.current?.stop();
      else {
        recognition.current?.start();
        setListening(true);
      }
    },
    toggleSpeaking() {
      if (speaking) window.speechSynthesis?.cancel();
      setSpeaking(!speaking);
    },
    speak(text: string) {
      if (!speaking || !text) return;
      const utterance = new SpeechSynthesisUtterance(text.replace(/[*_#`]/g, "").replace(/₹\s?(\d+)/g, "$1 rupees"));
      utterance.lang = /[\u0900-\u097F]/.test(text) ? "hi-IN" : "en-IN";
      window.speechSynthesis.speak(utterance);
    },
  };
}
