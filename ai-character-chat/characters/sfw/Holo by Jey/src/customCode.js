//TODO: fix the dumbassery i made
(function() {
    const TAG = "<terminate_sequence_activated>";
    const DEATH_REGEX = /\.{3,}\s*["'*]*\s*$/;

    const DEATH_TITLES = [
        "GAME OVER",
        "YOU DIED",
        "REST IN PEACE",
        "THE END",
        "LIGHTS OUT",
        "CURTAIN CALL",
        "NO SURVIVORS",
        "STORY OVER",
        "FATE SEALED",
        "GOODBYE",
    ];

    function pickTitle() {
        if (oc.thread.customData.deathTitle) return oc.thread.customData.deathTitle;
        const title = DEATH_TITLES[Math.floor(Math.random() * DEATH_TITLES.length)];
        oc.thread.customData.deathTitle = title;
        return title;
    }

    function formatText(text) {
        return text
            .replace(TAG, "")
            .trim()
            .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.*?)\*/g, '<em>$1</em>')
            .replace(/_(.*?)_/g, '<em>$1</em>');
    }

    async function generateDeathReport() {
        if (document.getElementById("death-report")) return;
        const reportArea = document.getElementById("report-loading");

        const charName = oc.character.name || "[redacted]";
        const charDesc = oc.character.roleInstruction || "[redacted]";
        const userDesc = oc.thread.userCharacter?.roleInstruction || "[redacted]";

        const history = oc.thread.messages
            .filter(m => m.author === "user" || m.author === "ai")
            .map(m => `${m.author === "ai" ? charName.toUpperCase() : "USER"}: ${m.content.replace(TAG, "").trim()}`)
            .join("\n");

        const prompt = `
You are an ancient, all-seeing deity who watches over roleplay universes. You have just witnessed someone die in their story.

Here is what you know:
- The character they were interacting with (${charName}): ${charDesc}
- Their own description: ${userDesc}
- The conversation that led to their death:
${history}

Write a short, teasing death commentary in this exact personality:
- Open dramatically, like Oh~ or Ahh... or *leans forward* — make it feel like you just watched something delicious unfold
- You're entertained, not cruel. Like a friend watching someone walk into a glass door.
- Reference SPECIFIC things from the conversation — what they said, what they did, the exact moment things went wrong
- Tease them about their choices like "...you really thought that would work, huh?" or "ohhh that decision. THAT decision."
- End with a tip on what they could've done differently, delivered like a disappointed but fond older sibling
- Keep it under 15 sentences. Punchy, humorous, and funny.
- Do NOT start with "I" and do NOT use the word "player"
- Do NOT treat this as part of the Roleplay
        `.trim();

        try {
            const response = await oc.getInstructCompletion({
                instruction: prompt,
                temperature: 0.9
            });

            const verdict = formatText(response.text);
            oc.thread.customData.deathVerdict = verdict;

            if (reportArea) {
                reportArea.id = "death-report";
                reportArea.innerHTML = `
                    <div style="animation: fadeUp 0.8s ease forwards;">
                        <div class="section-label">— verdict —</div>
                        <div style="color: #d4b0b0; font-size: 13px; line-height: 1.8;">${verdict}</div>
                    </div>
                `;
            }
        } catch (e) {
            if (reportArea) {
                reportArea.innerHTML = `<div style="color:#666; font-size:12px; margin-top:20px; letter-spacing:2px;">the deity is unavailable. you died alone.</div>`;
            }
        }
    }

    function restoreDeathReport() {
        const reportArea = document.getElementById("report-loading");
        if (!reportArea) return;
        const saved = oc.thread.customData.deathVerdict;
        if (saved) {
            reportArea.id = "death-report";
            reportArea.innerHTML = `
                <div>
                    <div class="section-label">— verdict —</div>
                    <div style="color: #d4b0b0; font-size: 13px; line-height: 1.8;">${saved}</div>
                </div>
            `;
        } else {
            generateDeathReport();
        }
    }

    function buildChatLog() {
        const charName = oc.character.name || "character";
        return oc.thread.messages
            .filter(m => m.author === "user" || m.author === "ai")
            .map(m => {
                const isAi = m.author === "ai";
                const label = isAi ? charName : "you";
                const color = isAi ? "#b89090" : "#778";
                return `
                    <div style="margin-bottom: 14px;">
                        <div style="font-size: 9px; letter-spacing: 3px; color: ${color}; margin-bottom: 3px; font-family: 'Courier New', monospace;">${label}</div>
                        <div style="font-size: 12px; color: #888; line-height: 1.7;">${formatText(m.content)}</div>
                    </div>
                `;
            }).join("");
    }

    function showUI() {
        if (document.getElementById("death-screen")) return;
        if (oc.window && !oc.window.isVisible) oc.window.show();

        const chatLog = buildChatLog();
        const title = pickTitle();

        document.body.innerHTML = `
            <style>
                @import url('https://fonts.googleapis.com/css2?family=Cinzel:wght@400;700&display=swap');

                * { box-sizing: border-box; margin: 0; padding: 0; }

                body {
                    background: #030000;
                    color: #ff2222;
                    padding: 30px 25px;
                    text-align: center;
                    font-family: 'Cinzel', 'Georgia', serif;
                    min-height: 100vh;
                    display: flex;
                    flex-direction: column;
                    justify-content: center;
                    align-items: center;
                    overflow-y: auto;
                    position: relative;
                }

                #bg-video {
                    position: fixed;
                    top: 0; left: 0;
                    width: 100%; height: 100%;
                    object-fit: cover;
                    opacity: 0.15;
                    z-index: 0;
                    pointer-events: none;
                }

                #bg-overlay {
                    position: fixed;
                    top: 0; left: 0;
                    width: 100%; height: 100%;
                    background: rgba(3, 0, 0, 0.25);
                    z-index: 0;
                    pointer-events: none;
                }

                #death-screen {
                    position: relative;
                    z-index: 1;
                    max-width: 480px;
                    width: 100%;
                }

                @keyframes revealTitle {
                    0%   { opacity: 0; letter-spacing: 30px; filter: blur(8px); }
                    100% { opacity: 1; letter-spacing: 10px; filter: blur(0); }
                }
                @keyframes fadeIn {
                    from { opacity: 0; transform: translateY(8px); }
                    to   { opacity: 1; transform: translateY(0); }
                }
                @keyframes fadeUp {
                    from { opacity: 0; transform: translateY(16px); }
                    to   { opacity: 1; transform: translateY(0); }
                }
                @keyframes pulse {
                    0%, 100% { opacity: 1; }
                    50%      { opacity: 0.3; }
                }
                @keyframes slideIn {
                    from { opacity: 0; transform: translateY(12px); }
                    to   { opacity: 1; transform: translateY(0); }
                }

                h1 {
                    font-size: 2.6rem;
                    letter-spacing: 10px;
                    text-shadow: 0 0 30px #ff0000, 0 0 60px #550000;
                    animation: revealTitle 1.4s ease forwards;
                    margin-bottom: 6px;
                }

                .subtitle {
                    color: #662222;
                    font-size: 10px;
                    letter-spacing: 5px;
                    text-transform: uppercase;
                    animation: fadeIn 1s ease 1s both;
                    margin-bottom: 20px;
                }

                .heartrate-wrap {
                    animation: slideIn 0.8s ease 1.6s both;
                    margin-bottom: 24px;
                    opacity: 0.7;
                }

                .heartrate-wrap video {
                    width: 100%;
                    max-width: 300px;
                    height: auto;
                    display: block;
                    margin: 0 auto;
                }

                .section-label {
                    color: #662222;
                    font-size: 9px;
                    text-transform: uppercase;
                    letter-spacing: 4px;
                    margin-bottom: 14px;
                    margin-top: 24px;
                    font-family: 'Courier New', monospace;
                }

                .divider {
                    width: 40px;
                    height: 1px;
                    background: #2a0000;
                    margin: 0 auto 20px;
                    animation: fadeIn 1s ease 1.2s both;
                }

                .loading-text {
                    color: #662222;
                    font-size: 10px;
                    text-transform: uppercase;
                    letter-spacing: 3px;
                    animation: pulse 2.5s infinite;
                    font-family: 'Courier New', monospace;
                    margin-top: 24px;
                }

                .log-btn {
                    background: none;
                    border: 1px solid #2a0000;
                    color: #662222;
                    font-family: 'Courier New', monospace;
                    font-size: 9px;
                    letter-spacing: 3px;
                    text-transform: uppercase;
                    padding: 8px 16px;
                    cursor: pointer;
                    margin-top: 28px;
                    transition: all 0.3s ease;
                    width: 100%;
                }
                .log-btn:hover {
                    border-color: #880000;
                    color: #aa3333;
                }

                #chat-log {
                    display: none;
                    text-align: left;
                    margin-top: 16px;
                    max-height: 260px;
                    overflow-y: auto;
                    border: 1px solid #1a0000;
                    padding: 16px;
                    scrollbar-width: thin;
                    scrollbar-color: #2a0000 transparent;
                }

                strong { color: #e8d0d0; }
                em { color: #cc7777; font-style: italic; }
            </style>

            <video id="bg-video" autoplay loop muted playsinline>
                <source src="https://user.uploads.dev/file/15a476b986dca8fd9b28a3464609b45f.webm" type="video/webm">
            </video>
            <div id="bg-overlay"></div>

            <div id="death-screen">
                <h1>${title}</h1>
                <div class="subtitle">your story ends here</div>

                <div class="heartrate-wrap">
                    <video autoplay loop muted playsinline>
                        <source src="https://user.uploads.dev/file/03aea767fa35d54ac8a23bbfd4ab39fc.webm" type="video/webm">
                    </video>
                </div>

                <div class="divider"></div>

                <div id="report-loading">
                    <p class="loading-text">consulting the death records</p>
                </div>

                <button class="log-btn" onclick="
                    const log = document.getElementById('chat-log');
                    const open = log.style.display === 'block';
                    log.style.display = open ? 'none' : 'block';
                    this.textContent = open ? '— view final moments —' : '— hide final moments —';
                ">— view final moments —</button>

                <div id="chat-log">${chatLog}</div>
            </div>
        `;

        restoreDeathReport();
    }

    function markDead() {
        oc.thread.customData.isDead = true;
        if (!oc.thread.name.includes("(over)")) {
            oc.thread.name = "(over) " + (oc.thread.name || "untitled");
        }
    }

    function lockThread() {
        const msgs = oc.thread.messages;
        if (msgs.length === 0) return;
        if (msgs[msgs.length - 1].author === "user") {
            msgs.pop();
        }
        if (msgs.length > 0) {
            msgs[msgs.length - 1].expectsReply = false;
        }
    }

    function trimToDeathMessage() {
        const msgs = oc.thread.messages;
        const deathIndex = msgs.findIndex(m => m.content.includes(TAG));
        if (deathIndex !== -1 && msgs.length > deathIndex + 1) {
            oc.thread.messages = msgs.slice(0, deathIndex + 1);
        }
        if (oc.thread.messages.length > 0) {
            oc.thread.messages[oc.thread.messages.length - 1].expectsReply = false;
        }
    }

    if (oc.thread.customData.isDead || oc.thread.name.includes("(over)")) {
        trimToDeathMessage();
        lockThread();
        showUI();
    }

    setInterval(() => {
        if (!oc.thread) return;

        if (oc.thread.customData.isDead || oc.thread.name.includes("(over)")) {
            trimToDeathMessage();
            lockThread();
            showUI();
            return;
        }

        const msgs = oc.thread.messages;
        if (msgs.length === 0) return;

        const deathIndex = msgs.findIndex(m => m.content.includes(TAG));
        if (deathIndex !== -1) {
            oc.thread.messages = msgs.slice(0, deathIndex + 1);
            oc.thread.messages[oc.thread.messages.length - 1].expectsReply = false;
            markDead();
            showUI();
            return;
        }

        const last = msgs[msgs.length - 1];
        if (last && last.author === "ai" && DEATH_REGEX.test(last.content)) {
            last.content += ` ${TAG}`;
            last.expectsReply = false;
            markDead();
            showUI();
        }
    }, 400);

})();