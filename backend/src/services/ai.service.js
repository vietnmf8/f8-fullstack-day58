const { chatRole } = require("@/configs/constants");
const OpenAI = require("openai");

const openaiClient = new OpenAI({
    apiKey: process.env.AI_GATEWAY_API_KEY,
    baseURL: "https://ai-gateway.vercel.sh/v1",
});

class AIService {
    /* Chat với AI có thể nhớ ngữ cảnh */
    async completions(
        systemPrompt,
        messages = [],
        model = "anthropic/claude-haiku-4.5",
    ) {
        const response = await openaiClient.chat.completions.create({
            model,
            messages: [
                {
                    role: chatRole.system,
                    content: systemPrompt,
                },

                ...messages,
            ],
            response_format: {
                type: "json_schema",
                json_schema: {
                    name: "fs_bash_manager",
                    strict: true,
                    schema: {
                        type: "object",
                        properties: {
                            action: {
                                type: "string",
                                enum: [
                                    "read_file",
                                    "write_file",
                                    "bash",
                                    "respond",
                                ],
                            },
                            payload: {
                                type: "object",
                                properties: {
                                    path: { type: ["string", "null"] },
                                    content: { type: ["string", "null"] },
                                    command: { type: ["string", "null"] },
                                    message: { type: ["string", "null"] },
                                },
                                required: [
                                    "path",
                                    "content",
                                    "command",
                                    "message",
                                ],
                                additionalProperties: false,
                            },
                        },
                        required: ["action", "payload"],
                        additionalProperties: false,
                    },
                },
            },
        });

        return response.choices[0].message.content;
    }
}

module.exports = new AIService();
