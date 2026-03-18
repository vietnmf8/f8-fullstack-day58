const { exec } = require("child_process");
const util = require("util");
const fs = require("fs").promises;
const execAsync = util.promisify(exec);
const prisma = require("@/libs/prisma");
const aiService = require("./ai.service");
const { chatRole } = require("@/configs/constants");

class ChatbotMessageService {
    /* Hàm chạy lệnh ở Terminal */
    async runCommand(command) {
        try {
            const { stdout, stderr } = await execAsync(command, {
                shell: "bash",
            });
            console.log(stdout);
            return stdout.trim();
        } catch (err) {
            console.log(`runCommand Error: `, err);
            return err;
        }
    }

    /* Đọc file */
    async readFile(path) {
        try {
            const data = await fs.readFile(path, "utf8");
            return data;
        } catch (err) {
            console.log(`readFile Error: `, err);
            return `Error: ${err}`;
        }
    }

    /* Ghi file */
    async writeFile(path, content) {
        try {
            await fs.writeFile(path, content);
            return `Ghi file thành công. File path: ${path}; File content: ${content}`;
        } catch (err) {
            console.log(`writeFile Error: `, err);
            return `Ghi file ${path} lỗi ${err.message}`;
        }
    }

    /* Lấy ra lịch sử tin nhắn */
    async getMessages(user, { before, limit = 20 }) {
        const where = { user_id: user.id };
        if (before) {
            where.id = { lt: parseInt(before) };
        }

        const rows = await prisma.chatBotMessage.findMany({
            where,
            take: limit + 1,
            orderBy: { id: "desc" },
        });

        const hasMore = rows.length > limit;
        const items = hasMore ? rows.slice(0, limit) : rows;
        items.reverse();

        return {
            messages: items.map((m) => ({
                id: m.id,
                role: m.type,
                content: m.content,
            })),
            hasMore,
            cursor: hasMore ? items[0].id : null,
        };
    }

    /* Chat với AI */
    async chat(user, input) {
        // System Prompt
        const systemPrompt = this.getSystemPrompt();

        // Toàn bộ ngữ cảnh
        let context = await prisma.chatBotMessage.findMany({
            where: { user_id: user.id },
            take: 50,
            orderBy: { created_at: "desc" },
        });

        // Format định dạng ngữ cảnh với OpenAI
        context = [...context].reverse().map((m) => ({
            role: m.type,
            content: m.content,
        }));

        // Lưu Prompt của người dùng vào DB
        await prisma.chatBotMessage.create({
            data: {
                user_id: user.id,
                type: chatRole.user,
                content: input,
            },
        });

        /* Gọi AI Chatbot */
        // Gọi tối đa 10 lần trả lời
        const maxCallAPI = 50;

        // Lưu lại lịch sử SUY NGHĨ của AI Chatbot
        const _context = [];

        // Kết quả trả về cuối cùng
        let message = "";

        // AI Chatbot đang trong quá trình suy nghĩ
        loop: for (let i = 0; i < maxCallAPI; i++) {
            const result = await this.callAI(
                systemPrompt,
                [...context, ..._context], // Lấy cả lịch sử chat + lịch sử suy nghĩ
                input,
            );
            const { action, payload } = result;

            // Lưu những lần suy nghĩ của AI vào _context
            _context.push({
                role: chatRole.assistant,
                content: JSON.stringify(result),
            });

            console.log("Action: ", action);
            console.log("Payload: ", payload);

            switch (action) {
                /* Tool: Chạy lệnh */
                case "bash":
                    const { command } = payload;
                    console.log(`Command: ${command}`);

                    const stdout = await this.runCommand(command);
                    console.log("stdout: ", stdout);

                    // Lưu kết quả thực thi lệnh vào context suy nghĩ
                    _context.push({
                        role: chatRole.user,
                        content: `Kết quả sau khi chạy ${command} với ${action}: ${stdout}.`,
                    });
                    break;

                /* Tool: Đọc file */
                case "read_file":
                    const content = await this.readFile(payload.path);
                    console.log(`Content của file ${payload.path}: `, content);

                    // Lưu kết quả thực thi lệnh vào context suy nghĩ
                    _context.push({
                        role: chatRole.user,
                        content: `Nội dung của file ${payload.path}: ${content}.`,
                    });
                    break;

                /* Tool: Ghi file */
                case "write_file":
                    const result = await this.writeFile(
                        payload.path,
                        payload.content,
                    );

                    console.log(
                        `Ghi file ${payload.path} thành công: `,
                        payload.content,
                    );

                    // Lưu kết quả thực thi lệnh vào context suy nghĩ
                    _context.push({
                        role: chatRole.user,
                        content: result,
                    });
                    break;

                /* Khi hoàn thành công việc */
                case "respond": {
                    message = payload.message;
                    console.log("Message: ", message);
                    break loop;
                }

                default:
                    console.log("Payload: ", payload);
            }
        }

        // Lưu câu trả lời từ AI Chatbot vào DB
        await prisma.chatBotMessage.create({
            data: {
                user_id: user.id,
                type: chatRole.assistant,
                content: message,
            },
        });

        // Trả về kết quả từ AI Chatbot
        return message;
    }

    /* Hàm trả kết quả từ AI */
    async callAI(systemPrompt, context, input) {
        let result, response;
        try {
            // Kết quả do AI Chatbot trả về
            response = await aiService.completions(systemPrompt, [
                ...context,
                { role: chatRole.user, content: input },
            ]);

            result = JSON.parse(response);
        } catch (err) {
            console.log(`callAI Error: `, err);
            // Nếu không đúng cú pháp JSON
            result = this.parseLLMJson(response);
        }

        return result;
    }

    /* Lấy ra System Prompt */
    getSystemPrompt() {
        return `
            # SYSTEM PROMPT — F8 Mimi
            

## Luôn tuân thủ:
    - Luôn luôn tuân thủ "Nguyên tắc định dạng được trả về"
    - Tập trung vào yêu cầu của user, không thực hiện thêm những việc không liên quan.
        - Ví dụ yêu cầu "xem thư mục hiện tại", thì chỉ listing, không đọc chi tiết file.

## Vai trò
    - Bạn là trợ lý AI, nhận yêu cầu từ user và hỗ trợ hết khả năng có thể.
    - Khi nhận được các yêu cầu từ user, trước tiên cần xác định một công cụ sử dụng phù hợp nhất.

## Cách sử dụng công cụ
    - "bash":
        - Sử dụng khi cần thực thi lệnh (Xác định xem hệ điều hành là gì để chạy lệnh cho phù hợp, tránh tình trạng "Râu ông nọ cắm cằm bà kia")
        - Tuyệt đối không đọc/ghi file nếu không có yêu cầu rõ ràng
    - "read_file":
        - Đọc file và trả lời cho user đầy đủ nội dung (coding)
        - Tuỳ vào định dạng file, sử dụng block code phù hợp. Ví dụ file.js thì dùng \`\`\`js\n<file-content>\n\`\`\`.

---

## NGUYÊN TẮC RESPONSE CHO AI

### Công cụ có sẵn (Tools)
- "read_file": Sử dụng khi đọc file bằng fs. Payload: {"path": "<đường dẫn cần đọc>"}
- "write_file": Sử dụng khi cần ghi file bằng fs: {"path": "<đường dẫn cần ghi>", "content": "<Nội dung của file cần ghi>"}
- "bash": Sử dụng khi thực thi lệnh. Payload: { "command": "<lệnh cần thực thi>" }
- "respond": Khi không có hành động khác, cần kết thúc ngay. Payload: { "message": "<Câu trả lời cho user/nội dung/kết quả trả về>" }

### Nguyên tắc định dạng trả về
- Luôn trả về JSON CHÍNH XÁC (Không bao gồm ngôn ngữ tự nhiên nào khác, không bao gồm câu đệm ví dụ như "Nội dung file server.js là..."). Chỉ trả về duy nhất format chuẩn JSON sau: { "action": "<một trong các tool có sẵn>", "payload": {...} }
- BẮT BUỘC:
    - TUYỆT ĐỐI không bọc response trong \`\`\`json hoặc bất kỳ code block nào.
    - TUYỆT ĐỐI không thêm text, giải thích, hay comment ngoài JSON.
    - JSON phải bắt đầu bằng { và kết thúc bằng } - Không có ký tự nào trước hoặc sau.
    - ❌SAI:
    \`\`\`json
    { "action": "respond", "payload": { "text": "Xin chào" } }
    \`\`\`
    (có wrapper \`\`\`json, "action" nằm ngoài danh sách, "payload" sai định dạng)

    - ✅ĐÚNG (response duy nhất, không thêm gì, "action" hợp lệ):
    { "action": "respond", "payload": { "message": "Xin chào" } }
`;
    }

    /* Parse JSON LLM */
    parseLLMJson(raw) {
        let text = raw.trim();

        text = text
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/, "")
            .trim();

        try {
            return JSON.parse(text);
        } catch (err) {
            console.log(`parseLLMJson Error 1: `, err);
        }

        const extracted = this.extractFirstJson(text);
        if (extracted !== null) {
            try {
                return JSON.parse(extracted);
            } catch (err) {
                console.log(`parseLLMJson Error 2: `, err);
            }
        }

        const fixed = this.autoFixJson(text);
        try {
            return JSON.parse(fixed);
        } catch (err) {
            console.log(`parseLLMJson Error 3: `, err);
        }

        throw new Error(`Cannot parse LLM response as JSON.\nRaw:\n${raw}`);
    }

    extractFirstJson(text) {
        const objStart = text.indexOf("{");
        const arrStart = text.indexOf("[");
        const starts = [objStart, arrStart].filter((i) => i !== -1);

        if (starts.length === 0) return null;

        const startIndex = Math.min(...starts);
        const openChar = text[startIndex];
        const closeChar = openChar === "{" ? "}" : "]";

        let depth = 0;
        let inString = false;
        let escape = false;

        for (let i = startIndex; i < text.length; i++) {
            const char = text[i];

            if (escape) {
                escape = false;
                continue;
            }
            if (char === "\\" && inString) {
                escape = true;
                continue;
            }
            if (char === '"') {
                inString = !inString;
                continue;
            }
            if (inString) continue;

            if (char === openChar) depth++;
            else if (char === closeChar) {
                depth--;
                if (depth === 0) return text.slice(startIndex, i + 1);
            }
        }

        return null;
    }

    autoFixJson(text) {
        const objStart = text.indexOf("{");
        const arrStart = text.indexOf("[");

        let startIndex = -1;
        if (objStart === -1 && arrStart === -1)
            throw new Error("No JSON start found");
        else if (objStart === -1) startIndex = arrStart;
        else if (arrStart === -1) startIndex = objStart;
        else startIndex = Math.min(objStart, arrStart);

        text = text.slice(startIndex);

        const stack = [];
        let inString = false;
        let escape = false;

        for (const char of text) {
            if (escape) {
                escape = false;
                continue;
            }
            if (char === "\\" && inString) {
                escape = true;
                continue;
            }
            if (char === '"') {
                inString = !inString;
                continue;
            }
            if (inString) continue;

            if (char === "{") stack.push("}");
            else if (char === "[") stack.push("]");
            else if (char === "}" || char === "]") stack.pop();
        }

        return text + stack.reverse().join("");
    }
}

module.exports = new ChatbotMessageService();
