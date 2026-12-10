// Function to update the content of the stats box
function updateStatsBoxDisplay() {
    const statsBox = document.getElementById('statsBox');
    if (!statsBox) {
        console.warn("JS: Stats box element 'statsBox' not found. Retrying...");
        setTimeout(updateStatsBoxDisplay, 50); // Retry if not found yet
        return;
    }

    // Retrieve new stat values
    const healthValue = window.Perchance.state.healthValue || 100;
    const mentalHealthValue = window.Perchance.state.mentalHealthValue || 100;
    const foodValue = window.Perchance.state.foodValue || 100;
    const waterValue = window.Perchance.state.waterValue || 100;

    // Retrieve max values (optional, but good for consistency if you ever show X/Y)
    const healthMax = window.Perchance.state.healthMax || 100;
    const mentalHealthMax = window.Perchance.state.mentalHealthMax || 100;
    const foodMax = window.Perchance.state.foodMax || 100;
    const waterMax = window.Perchance.state.waterMax || 100;

    // Function to convert numbers to double-struck Unicode (or remove if not wanted)
    const toDoubleStruck = (num) => {
        const digits = String(num);
        let result = '';
        for (let i = 0; i < digits.length; i++) {
            const char = digits[i];
            if (char >= '0' && char <= '9') {
                result += String.fromCodePoint(char.charCodeAt(0) + 0x1D7D8 - 0x30);
            } else {
                result += char;
            }
        }
        return result;
    };

    // Construct the display string with new icons and values
    // Using regular numbers for now, as double-struck on single numbers can look odd with emojis.
    // If you prefer double-struck, change healthValue below to toDoubleStruck(healthValue) etc.
    const displayString = `❤️${healthValue} | 🧠${mentalHealthValue} | 🍗${foodValue} | 🥛${waterValue}`;

    statsBox.textContent = displayString; // Update the text content of the box
}

// Watchers: Call updateStatsBoxDisplay whenever these new values change
oc.addVariableWatcher("healthValue", function() {
    updateStatsBoxDisplay();
});

oc.addVariableWatcher("mentalHealthValue", function() {
    updateStatsBoxDisplay();
});

oc.addVariableWatcher("foodValue", function() {
    updateStatsBoxDisplay();
});

oc.addVariableWatcher("waterValue", function() {
    updateStatsBoxDisplay();
});

// Initial call to set up the stats box display when the page loads
setTimeout(updateStatsBoxDisplay, 0);
