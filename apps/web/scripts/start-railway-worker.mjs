if (process.env.TITANOS_START_SOCIAL_WORKER === "true") {
  await import("../dist-social/scripts/social-worker.js");
} else {
  console.log("TitanOS social worker is paused. Set TITANOS_START_SOCIAL_WORKER=true after the web migrations and roster import.");
}
