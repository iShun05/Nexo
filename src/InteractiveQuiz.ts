type Question = {
  type: "true-false" | "single" | "multiple";
  prompt: string;
  options: string[];
  correct: number[];
  hints: string[];
  explanation: string;
};
type Quiz = { title: string; questions: Question[] };

export function wantsQuiz(text: string) {
  const normalized = text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
  if (/^\/test(?:\s|$)/.test(normalized)) return true;
  const subject = "(?:test(?!\\s+(?:unitari|de integracion|de software))\\b|cuestionario\\b|quiz\\b|examen\\b|preguntas?\\s+(?:tipo test|interactivas?|de verdadero|de opcion))";
  return new RegExp("(?:^|[.!?\\n]\\s*)(?:por favor[,]?\\s+)?(?:(?:haz(?:me)?|crea(?:me)?|genera(?:me)?|prepara(?:me)?|monta(?:me)?|dame|quiero|necesito|pongamos|ponme)\\s+[^.!?\\n]{0,55}?" + subject + "|" + subject + ")").test(normalized);
}

export function parseQuiz(raw: string): Quiz | undefined {
  if (!raw || raw.length > 120_000) return;
  const isText = (value: unknown, max: number): value is string =>
    typeof value === "string" && Boolean(value.trim()) && value.length <= max;
  try {
    const quiz = JSON.parse(raw) as Quiz;
    if (!quiz || !isText(quiz.title, 180) || !Array.isArray(quiz.questions) ||
        quiz.questions.length < 1 || quiz.questions.length > 50) return;
    for (const question of quiz.questions) {
      if (!question || !["true-false", "single", "multiple"].includes(question.type) ||
          !isText(question.prompt, 2400) || !Array.isArray(question.options) ||
          question.options.length < 2 || question.options.length > 8 ||
          !question.options.every(option => isText(option, 1200) || typeof option === "number" && Number.isFinite(option)) ||
          !Array.isArray(question.correct) || !question.correct.length ||
          new Set(question.correct).size !== question.correct.length ||
          !question.correct.every(index => Number.isInteger(index) && index >= 0 && index < question.options.length) ||
          (question.type !== "multiple" && question.correct.length !== 1) ||
          (question.type === "true-false" && question.options.length !== 2) ||
          !Array.isArray(question.hints) || question.hints.length > 6 ||
          !question.hints.every(hint => isText(hint, 1000)) ||
          !isText(question.explanation, 2400)) return;
      const labels = question.options.map(option => String(option).trim());
      const options = [...new Set(labels)];
      if (options.length < 2 || question.type === "true-false" && options.length !== 2) return;
      question.correct = [...new Set(question.correct.map(index => options.indexOf(labels[index])))];
      question.options = options;
    }
    return quiz;
  } catch {
    return;
  }
}

const activeQuizzes = new Map<string, { raw: string; panel: HTMLElement }>();

export function mountQuizzes(root: HTMLElement, save?: (raw: string) => Promise<void>) {
  for (const slot of root.querySelectorAll<HTMLElement>("[data-quiz-content]")) {
    const raw = slot.dataset.quizContent!;
    const key = slot.dataset.quizKey!;
    let active = activeQuizzes.get(key);
    if (active?.raw !== raw) {
      const quiz = parseQuiz(raw);
      if (!quiz) {
        slot.textContent = "No se pudo cargar el test. Pide al asistente que lo genere de nuevo.";
        slot.className = "quiz-card";
        continue;
      }
      active = { raw, panel: createQuiz(quiz, save) };
      activeQuizzes.set(key, active);
      if (activeQuizzes.size > 100) activeQuizzes.delete(activeQuizzes.keys().next().value!);
    }
    slot.replaceWith(active.panel);
  }
}

function createQuiz(quiz: Quiz, save?: (raw: string) => Promise<void>) {
  const panel = document.createElement("section");
  panel.className = "quiz-card";
  panel.setAttribute("aria-label", quiz.title);
  panel.innerHTML = '<header><strong></strong><span class="quiz-score" aria-live="polite"></span></header><form><fieldset><legend></legend><p class="quiz-instruction"></p><div class="quiz-options"></div></fieldset><div class="quiz-actions"><button type="submit">Comprobar</button><button type="button" class="quiz-hint">Ver pista</button><button type="button" class="quiz-next" hidden>Siguiente</button><button type="button" class="quiz-reset" hidden>Repetir test</button></div><ol class="quiz-hints" aria-live="polite" hidden></ol><p class="quiz-feedback" role="status"></p></form>';
  if (save) {
    const exportButton = document.createElement("button");
    exportButton.type = "button";
    exportButton.textContent = "Guardar test como archivo";
    exportButton.onclick = async () => {
      exportButton.disabled = true;
      try {
        await save(JSON.stringify(quiz, null, 2) + "\n");
        exportButton.textContent = "Test guardado";
      } catch (reason) {
        exportButton.title = String(reason);
        exportButton.textContent = "No se pudo guardar el test";
        exportButton.disabled = false;
      }
    };
    panel.querySelector(".quiz-actions")?.append(exportButton);
  }
  panel.querySelector("strong")!.textContent = quiz.title;
  const form = panel.querySelector("form")!;
  const score = panel.querySelector(".quiz-score")!;
  const prompt = panel.querySelector("legend")!;
  const instructions = panel.querySelector(".quiz-instruction")!;
  const options = panel.querySelector(".quiz-options")!;
  const check = panel.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const hint = panel.querySelector<HTMLButtonElement>(".quiz-hint")!;
  const next = panel.querySelector<HTMLButtonElement>(".quiz-next")!;
  const reset = panel.querySelector<HTMLButtonElement>(".quiz-reset")!;
  const hints = panel.querySelector<HTMLOListElement>(".quiz-hints")!;
  const feedback = panel.querySelector<HTMLElement>(".quiz-feedback")!;
  let position = 0;
  let correct = 0;
  let shownHints = 0;
  let checked = false;

  const showHint = () => {
    const question = quiz.questions[position];
    if (shownHints >= question.hints.length) return;
    const item = document.createElement("li");
    item.textContent = question.hints[shownHints++];
    hints.append(item);
    hints.hidden = false;
    hint.hidden = shownHints >= question.hints.length;
  };
  function showQuestion() {
    const question = quiz.questions[position];
    score.textContent = (position + 1) + " de " + quiz.questions.length + " · " + correct + " aciertos";
    prompt.textContent = question.prompt;
    instructions.textContent = question.type === "multiple" ? "Marca todas las respuestas correctas." :
      question.type === "true-false" ? "Elige verdadero o falso." : "Elige una respuesta.";
    const order = question.options.map((_, index) => index);
    for (let index = order.length - 1; index > 0 && question.type !== "true-false"; index--) {
      const other = Math.floor(Math.random() * (index + 1));
      [order[index], order[other]] = [order[other], order[index]];
    }
    options.replaceChildren(...order.map(index => {
      const label = document.createElement("label");
      const field = document.createElement("input");
      field.type = question.type === "multiple" ? "checkbox" : "radio";
      field.name = "answer";
      field.value = String(index);
      const caption = document.createElement("span");
      caption.textContent = question.options[index];
      label.append(field, caption);
      return label;
    }));
    checked = false;
    shownHints = 0;
    hints.replaceChildren();
    hints.hidden = true;
    feedback.textContent = "";
    feedback.removeAttribute("data-result");
    check.disabled = true;
    next.hidden = reset.hidden = true;
    check.hidden = false;
    hint.hidden = question.hints.length === 0;
  }
  form.onchange = () => { check.disabled = !options.querySelector(":checked"); };
  form.onsubmit = event => {
    event.preventDefault();
    if (checked) return;
    const question = quiz.questions[position];
    const fields = [...options.querySelectorAll("input")];
    const selection = fields.filter(field => field.checked).map(field => Number(field.value));
    if (!selection.length) return;
    checked = true;
    const success = selection.length === question.correct.length && selection.every(index => question.correct.includes(index));
    if (success) correct++;
    if (!success && !shownHints) showHint();
    for (const field of fields) field.disabled = true;
    const solution = question.correct.map(index => question.options[index]).join(" · ");
    feedback.dataset.result = success ? "correct" : "incorrect";
    feedback.textContent = (success ? "Correcto. " : "Respuesta correcta: " + solution + ". ") + question.explanation;
    score.textContent = correct + " aciertos de " + (position + 1) + " respondidas";
    check.hidden = hint.hidden = true;
    const last = position + 1 === quiz.questions.length;
    next.hidden = last;
    reset.hidden = !last;
    (last ? reset : next).focus();
  };
  hint.onclick = showHint;
  next.onclick = () => {
    position++;
    showQuestion();
    options.querySelector("input")?.focus();
  };
  reset.onclick = () => {
    position = correct = 0;
    showQuestion();
    options.querySelector("input")?.focus();
  };
  showQuestion();
  return panel;
}
