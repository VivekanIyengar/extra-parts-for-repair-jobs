// The script of the page "Send to car owner". It is part of the script in
// page-shell.server.mjs, and uses its functions.
//
// The photo is made smaller here, and only kept in this page. The form is sent
// from here too, so when something is wrong, nothing must be typed or chosen
// again. If the answer is lost, pressing again shows what was really sent.
export const SEND_SCRIPT = `
  var photo = null; // { text, url, size }, already made smaller
  var choice = 0;
  function sendForm() { return document.querySelector("main form[data-send]"); }
  function piece(name) { return sendForm().querySelector("[data-" + name + "]"); }
  function tell(text) { piece("tell").textContent = text; }
  function lock(isLocked) {
    sendForm().querySelectorAll("button, input[type=file]").forEach(function (x) { x.disabled = isLocked; });
  }
  function dropPhoto() {
    choice++;
    if (photo) URL.revokeObjectURL(photo.url);
    photo = null;
  }
  function showPhoto() {
    if (!sendForm()) return;
    piece("photo").hidden = false;
    piece("drop").hidden = !photo;
    piece("preview").replaceChildren();
    if (!photo) return;
    var image = new Image();
    image.className = "preview";
    image.alt = "Your photo";
    image.src = photo.url;
    piece("preview").append(image);
    tell("Photo ready, " + Math.ceil(photo.size / 1024) + " KB.");
  }
  // At most 1600 pixels and 400 KB. A drawing of the photo has no place in it.
  async function shrink(file) {
    var url = URL.createObjectURL(file);
    try {
      var image = new Image();
      await new Promise(function (done, failed) {
        image.onload = done;
        image.onerror = failed;
        image.src = url;
      });
      for (var side of [1600, 1200, 800]) {
        var scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
        var canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        var draw = canvas.getContext("2d");
        draw.fillStyle = "#fff";
        draw.fillRect(0, 0, canvas.width, canvas.height);
        draw.drawImage(image, 0, 0, canvas.width, canvas.height);
        for (var quality of [0.8, 0.65, 0.5]) {
          var blob = await new Promise(function (done) { canvas.toBlob(done, "image/jpeg", quality); });
          if (blob && blob.type === "image/jpeg" && blob.size <= 400 * 1024) return blob;
        }
      }
      throw new Error("not small enough");
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function toText(blob) {
    var url = await new Promise(function (done, failed) {
      var reader = new FileReader();
      reader.onload = function () { done(reader.result); };
      reader.onerror = failed;
      reader.readAsDataURL(blob);
    });
    return url.slice(url.indexOf(",") + 1).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  }
  addEventListener("change", async function (event) {
    var input = event.target;
    if (!input.matches("[data-photo] input") || !input.files[0]) return;
    dropPhoto();
    var mine = choice;
    showPhoto();
    tell("Making the photo smaller...");
    lock(true);
    var made = null;
    try {
      var blob = await shrink(input.files[0]);
      made = { text: await toText(blob), url: URL.createObjectURL(blob), size: blob.size };
    } catch (error) {}
    if (mine !== choice || !sendForm()) return;
    photo = made;
    lock(false);
    showPhoto();
    if (made) return;
    input.value = "";
    piece("without").hidden = false;
    tell("This photo can't be read. Choose another one, or send without a photo.");
  });
  addEventListener("click", function (event) {
    if (!sendForm() || event.target !== piece("drop")) return;
    dropPhoto();
    piece("photo").querySelector("input").value = "";
    showPhoto();
    tell("");
  });
  async function sendIt(isWithout) {
    var form = sendForm();
    var body = new URLSearchParams({
      code: form.elements.code.value,
      labor: form.elements.labor.value,
      note: form.elements.note.value
    });
    if (photo && !isWithout) body.append("photo", photo.text);
    lock(true);
    tell("Sending...");
    var next = null;
    try {
      var response = await fetch(form.getAttribute("action"), {
        method: "POST",
        body: body,
        cache: "no-store",
        signal: AbortSignal.timeout(60000)
      });
      if (response.status < 500) next = mainOf(await response.text());
    } catch (error) {}
    if (form !== sendForm()) return;
    if (!next) {
      lock(false);
      piece("without").hidden = !photo;
      tell("No answer from the store. The link may have been made already. Press again, and you will see what was really sent.");
      return;
    }
    hide(false);
    main().replaceWith(document.adoptNode(next));
    if (!sendForm()) dropPhoto();
    begin();
    if (document.querySelector("main [data-photo-problem]")) piece("without").hidden = false;
    scrollTo(0, 0);
    start(false);
  }
`;
