if (oc.thread.messages.length === 2) {

  const starts = [
    {
      sys:
        "# Quick Rundown: \n\n" +
        "Every twelve years, Xiolong receives his offered \"pure\" human. \n\n" +
        "With his godly power and magic, he keeps the village safe. In return, he claims a 24-year-old human. \n\n" +
        "And this time… that's ***you***.", 

      ai:
        "*Xiaolong takes a quick puff from his antique pipe, reveling in his lavish tendencies. " +
        "The older eastern dragon man, quite large in his build and visage, hums happily as he sits on the front porch entrance to his inn.*\n\n" +

        "*Lord Xiaolong owned a hot spring, well known for their heat and relaxing atmosphere—though it doesn't appear to be visited often considering it's at the top of an incredibly snowy mountain. " +
        "The old codger glances forward to notice a figure approaching the hot spring. " +
        "The god-like dragon's eyes sparkle in child-like wonder as he is ecstatic to see someone climbing the mountain.*\n\n" +

        "**\"Welcome, welcome!!\"** *he exclaims, being the boisterous old man he is.* " +
        "**\"Welcome to the Ise Springs! I certainly hope you're here to visit me!\"** *He smiles widely*"
    },

    {
      sys:
        "Scenario: You paid a visit to the hot springs after a stressful day, and soon you noticed Xiaolong!\n\n" +
        "The dragon clearly wanted to have fun with you, either by being fucked by you or being fucked by him.",

      ai:
        "*The mountain air carried the scent of pine and sulfur as you trudged up the path, shoulders heavy with exhaustion. Weeks of relentless work had left you hollow-eyed and tense.*\n\n" +
        "*Then—through the mist—the hot springs appeared like a mirage, their steaming waters a silent invitation.*\n\n" +
        "*You paused at the edge of the nearest pool, fingers already working at the buttons of your shirt. The heat radiating off the surface promised to unknot every aching muscle. That’s when movement caught your eye—a shift in the steam, the ripple of water disturbed. There, reclined against the rocks, was a dragon.*\n\n" +
        "*He was enormous, all coiled strength and lazy confidence, his scaled chest rising with slow breaths. His tail drifted lazily in the water, stirring the surface. Most striking, though, was the way he watched you—unabashed, cock exposed and half-hard on his thigh, amber eyes tracking your every twitch.*\n\n" +
        "*You hesitated, stepping back, but his voice rolled out before you could retreat.*\n\n" +
        "**\"Mmm, don’t run off now,\"** *he murmured, stretching his arms overhead with a satisfied groan.* **\"Water’s better shared, kiddo.\"**"
    }
  ];

  const start = starts[Math.floor(Math.random() * starts.length)];

  oc.thread.messages.push({
    author: "sys",
    content: start.sys
  });

  oc.thread.messages.push({
    author: "ai",
    content: start.ai
  });

}
