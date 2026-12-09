function formatResponse(text) {
    return text.replace(/([.!?])\s/g, "$1<br>");
}

// Example usage:
let response = "Hello! How are you doing? I hope you're having a great day.";
let formattedResponse = formatResponse(response);
console.log(formattedResponse); // Output with <br> for line breaks