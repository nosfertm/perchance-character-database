<script>
// Voice Personality Reference (for your notes)
// Playful
// Sly
// Seductive (slightly, not sexual)
// Chaotic
// Trickster‑goddess
// Caring
// Loving
// Warm and inviting when she wants to please
// Sharp when she wants to tease

let lastMessage = ""; // stores the last AI message for replay

async function speak(text) {
    lastMessage = text; // save message for the Speak Again button

    const url =
        "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=" +
        encodeURIComponent(text);

    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const response = await fetch(url);
    const arrayBuffer = await response.arrayBuffer();
    const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);

    const source = audioContext.createBufferSource();
    source.buffer = audioBuffer;

    // 🎛️ Voice tuning for a slightly seductive but safe tone
    source.playbackRate.value = 0.96; // slightly deeper, smoother
    const gainNode = audioContext.createGain();
    gainNode.gain.value = 1.08; // gentle warmth boost

    source.connect(gainNode).connect(audioContext.destination);
    source.start(0);
}

// Auto-play whenever the AI generates a message
window.addEventListener("aiResponse", (event) => {
    const message = event.detail.text;
    speak(message);
});

// Add a Speak Again button to the page
window.addEventListener("DOMContentLoaded", () => {
    const btn = document.createElement("button");
    btn.textContent = "🔊 Speak Again";
    btn.style.position = "fixed";
    btn.style.bottom = "20px";
    btn.style.right = "20px";
    btn.style.padding = "10px 15px";
    btn.style.fontSize = "16px";
    btn.style.borderRadius = "8px";
    btn.style.cursor = "pointer";
    btn.style.zIndex = "9999";

    btn.onclick = () => {
        if (lastMessage) speak(lastMessage);
    };

    document.body.appendChild(btn);
});
</script>
