// 无网络、无模型路径选项。父进程传递已核对的只读描述符，并按行发送一次意图任务。
#include "memory.h"
#include "llama.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <memory>
#include <string>
#include <vector>
#include <sys/stat.h>
#include <fcntl.h>

namespace {
constexpr int capacity = 131072;
constexpr int batchSize = 256;
using Clock = std::chrono::steady_clock;
using Tokens = std::vector<llama_token>;
int elapsed(Clock::time_point from) {
    return (int)std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - from).count();
}

void send(NSDictionary *message) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:message options:0 error:nil];
    if (!data || fwrite(data.bytes, 1, data.length, stdout) != data.length) _exit(1);
    fputc('\n', stdout);
    fflush(stdout);
}

// 只有上一轮存在待确认的方向，才有「同向偏移」这个选项。
std::string driftRule(NSDictionary *input, bool early = false) {
    std::string normal = R"gbnf("\"寒暄\"" | "\"待定\"")gbnf";
    if (!early) normal += R"gbnf( | "\"相关\"")gbnf";
    if ([input[@"watching"] boolValue]) normal += R"gbnf( | "\"延续新题\"")gbnf";
    return "\ndrift ::= " + normal + R"gbnf( | ("\"无关\",\"direction\":\"" phrase{1,20} "\"")
phrase ::= [^"\\\x00-\x1F]
)gbnf";
}

// 一个来源一次解析。只放开本次启用的字段，方向数可为零。
// 轨迹的序号仅在这一份输入中有效，服务端核对快照后映射回稳定编号。
std::string contextGrammar(NSDictionary *input, bool nested = false) {
    int slots = std::clamp([input[@"topics"] intValue], 0, 5);
    std::string link = R"gbnf("\"新问题\",\"match\":0")gbnf";
    if (slots) {
        // 小模型先区分学习目标，再选本轮可见的已有问题。编号不对外使用。
        link = "(" + link + R"gbnf( | ("\"举例\"" | "\"同一问题\"") ",\"match\":" [1-)gbnf" +
               std::to_string(slots) + "])";
    }
    // 短问答、已判定的话题和没有变化的字段由本地保留，合并解码时不再要求复述。
    std::string rule = std::string(nested ? "note" : "root") + R"gbnf( ::= "{")gbnf";
    bool empty = true;
    auto field = [&](const std::string &name, const std::string &type) {
        if (!empty) rule += R"( ",")";
        rule += " \"\\\"" + name + "\\\":\" " + type;
        empty = false;
    };
    if (![input[@"decided"] boolValue]) {
        if (nested && !slots) field("drift", "initial");
        else field("关系", "drift");
    }
    if (!nested || slots) field("cue", "cue");
    if (!nested || slots) field("relation", link);
    if (!nested || [input[@"topicNeeded"] boolValue]) field("topic", "topic");
    if ([input[@"compress"] boolValue]) field("question", "digest");
    else if (!nested) field("question", "\"null\"");
    if (![input[@"verbatim"] boolValue]) field("answer", "digest");
    else if (!nested) field("answer", "\"null\"");
    field("summary", "summary");
    if ([input[@"inherit"] boolValue]) field("background", "(\"null\" | noteparent)");
    else if (!nested) field("background", "\"null\"");
    rule += R"gbnf( "}"
summary ::= "{")gbnf";
    empty = true;
    if (!nested || [input[@"goalNeeded"] boolValue]) field("goal", "goal");
    if (!nested || slots) field("shift", "shift");
    field("known", "known");
    if (!nested || [input[@"openNeeded"] boolValue]) field("open", "pending");
    return rule + R"gbnf( "}"
cue ::= "\"" notechar{1,16} "\""
initial ::= ("\"主线\"" | "\"闲聊\"" | "\"不确定\"")
topic ::= "\"" notechar{0,50} "\""
digest ::= "\"" notechar{1,200} "\""
goal ::= "\"" phrase{0,36} "\""
shift ::= "\"" phrase{0,48} "\""
known ::= "\"" phrase{0,92} "\""
pending ::= "\"" phrase{0,48} "\""
noteparent ::= "\"" notechar{1,100} "\""
notechar ::= [^"\\\x00-\x1F] | "\\" ["\\]
)gbnf" + driftRule(input);
}

std::string grammar(NSString *mode, bool first, bool directions, int limit, bool naming, NSDictionary *review) {
    if ([mode isEqual:@"practice"]) {
        return R"gbnf(root ::= "{\"focus\":" [0-4] ",\"direction\":\"" ("前置" | "变式" | "辨析" | "巩固" | "复验" | "迁移" | "探索") "\",\"next\":" [0-8] "}")gbnf";
    }
    // 先流出可用的建议。没有下一问也要整理完整问答，两类背景分别约束。
    std::string end = review ? R"gbnf( ",\"note\":" note "}")gbnf" : R"gbnf( "}")gbnf";
    std::string rule = R"gbnf(root ::= stop | explore
stop ::= "{\"state\":\"" ("结束" | "待补充") "\"")gbnf" + end + R"gbnf(
explore ::= "{\"state\":\"继续\",")gbnf";
    bool empty = true;
    auto field = [&](const std::string &value) {
        if (!empty) rule += R"( ",")";
        rule += " " + value;
        empty = false;
    };
    if (![mode isEqual:@"branches"]) field(naming ? R"("\"completion\":" ("null" | title))" : R"("\"completion\":" maybe)");
    if (first) field(R"("\"first\":" maybe)");
    if (directions) {
        // 逐个输出方向，允许随时结束。不让模型预报数量，以免它被首问锚定成一个方向。
        std::string more;
        if (limit != 1) more = R"( ("," item))" + (limit ? "{0," + std::to_string(limit - 1) + "}" : "*");
        // 合并任务先选是否有方向。小模型写完两个问题后容易直接把方括号闭合，
        // 让它在 null 与开始列举之间选择，既能不推荐，也能逐项流出。
        std::string list = review
            ? R"("\"branches\":" ("null" | "[" item)" + more + R"( "]"))"
            : R"("\"branches\":[" (item)" + more + R"()? "]")";
        field(list + R"( ",\"background\":" ("null" | background))");
    } else {
        if ([mode isEqual:@"chat"]) field(R"("\"capsule\":" ("null" | bridge))");
    }
    return rule + end + R"gbnf(
background ::= "\"" char{1,100} "\""
maybe ::= "null" | text
item ::= "{\"title\":" title ",\"question\":" text "}"
bridge ::= "{\"prior\":" title ",\"current\":" title ",\"title\":" title ",\"question\":" text "}"
title ::= "\"" char{1,20} "\""
text ::= "\"" word{4,96} [？?] "\""
word ::= [^"\\<>{}。？?…\x00-\x1F] | escaped
char ::= [^"\\<>{}…\x00-\x1F] | escaped
escaped ::= "\\" ("\"" | "\\" [^"\\<>{}。？?…\x00-\x1F])
)gbnf" + (review ? contextGrammar(review, true) : "");
}

struct Engine {
    llama_model *model = nullptr;
    llama_context *ctx = nullptr;
    llama_batch_ext *batch = nullptr;
    const llama_vocab *vocab = nullptr;
    int maxTokens = capacity;
    int cancellation = -1;
    // 单一序列只暂存一份尚未采样的前缀。身份由父进程生成，不是节点标题或请求正文。
    NSString *owner = nil;
    Tokens prefix;

    void clear() {
        owner = nil;
        prefix.clear();
        if (ctx) llama_memory_clear(llama_get_memory(ctx), true);
    }

    // 每次只运行一个序列。用编号区分晚到的停止信号和下一轮，不卸载权重。
    bool cancelled(uint64_t job) {
        uint64_t key;
        while (cancellation >= 0 && read(cancellation, &key, sizeof(key)) == sizeof(key))
            if (job && key == job) return true;
        return false;
    }

    bool open(FILE *file) {
        auto gpu = ggml_backend_dev_by_type(GGML_BACKEND_DEVICE_TYPE_GPU);
        if (!gpu) return false;
        ggml_backend_dev_t devices[] = {gpu, nullptr};
        auto modelParams = llama_model_default_params();
        modelParams.devices = devices;
        modelParams.n_gpu_layers = -1;
        // 在统一内存里直接装入模型，不额外保留文件映射或锁定物理页。
        modelParams.load_mode = LLAMA_LOAD_MODE_NONE;
        modelParams.split_mode = LLAMA_SPLIT_MODE_NONE;
        model = llama_model_load_from_file_ptr(file, modelParams);
        if (!model) return false;
        char arch[48] = {};
        if (llama_model_meta_val_str(model, "general.architecture", arch, sizeof(arch)) < 0 ||
            strcmp(arch, "qwen35") != 0 || llama_model_n_params(model) > 2600000000ULL) return false;
        vocab = llama_model_get_vocab(model);
        maxTokens = std::min(maxTokens, (int)llama_model_n_ctx_train(model));
        return llama_model_n_params(model) > 1000000000ULL && maxTokens >= 4096 &&
               budget::device.currentAllocatedSize > 1000000000ULL;
    }

    void releaseContext() {
        owner = nil;
        prefix.clear();
        if (batch) llama_batch_ext_free(batch);
        if (ctx) llama_free(ctx);
        batch = nullptr;
        ctx = nullptr;
    }

    bool reserve(int needed) {
        // 只按本次实际词元数分档分配 KV。更换上下文前先释放旧的一份。
        int size = 4096;
        while (size < needed && size < maxTokens) size *= 2;
        size = std::min(size, maxTokens);
        if (ctx && llama_n_ctx(ctx) >= needed && (llama_n_ctx(ctx) <= 16384 || llama_n_ctx(ctx) == size))
            return true;
        releaseContext();
        auto params = llama_context_default_params();
        params.n_ctx = size;
        params.type_k = params.type_v = GGML_TYPE_Q8_0;
        params.n_batch = params.n_ubatch = batchSize;
        params.n_outputs_max = 1;
        params.n_seq_max = 1;
        params.n_threads = params.n_threads_batch = 4;
        params.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_ENABLED;
        ctx = llama_init_from_model(model, params);
        if (!ctx || llama_n_ctx(ctx) != size || llama_n_seq_max(ctx) != 1) {
            releaseContext();
            return false;
        }
        batch = llama_batch_ext_init(ctx);
        if (!batch) releaseContext();
        return batch != nullptr;
    }

    ~Engine() {
        releaseContext();
        if (model) llama_model_free(model);
    }

    Tokens encode(const std::string &str, bool special) {
        Tokens out(str.size() + 16);
        int n = llama_tokenize(vocab, str.data(), (int)str.size(), out.data(), (int)out.size(), false, special);
        if (n < 0) throw 1;
        out.resize(n);
        return out;
    }

    bool decode(const llama_token *tokens, int count, int first, bool logits) {
        llama_batch_ext_clear(batch);
        for (int i = 0; i < count; i++) {
            int j = llama_batch_ext_add_token(batch, 0, tokens[i]);
            llama_pos pos = first + i;
            llama_batch_ext_set_pos(batch, j, &pos);
        }
        if (logits) llama_batch_ext_set_output_logits(batch, count - 1, true);
        return llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch) == 0;
    }

    // 最高分词元合法时，结果与全词表语法过滤后贪心采样一致。只有不合法时才检查完整词表。
    llama_token choose(llama_sampler *chain, llama_sampler *rule) {
        const float *scores = llama_get_logits_ith(ctx, -1);
        if (!scores) throw 2;
        const float *best = std::max_element(scores, scores + llama_vocab_n_tokens(vocab));
        llama_token id = (llama_token)(best - scores);
        llama_token_data candidate{id, *best, 0};
        llama_token_data_array one{&candidate, 1, -1, false};
        llama_sampler_apply(rule, &one);
        if (!std::isfinite(candidate.logit)) return llama_sampler_sample(chain, ctx, -1);
        llama_sampler_accept(chain, id);
        return id;
    }

    NSDictionary *run(NSDictionary *input) {
        auto start = Clock::now();
        NSString *key = input[@"readAhead"];
        if (![key isKindOfClass:NSString.class] || key.length != 32) key = nil;
        if ([input[@"discard"] boolValue]) {
            if ([owner isEqual:key]) clear();
            return @{@"discarded":@YES};
        }
        const bool prepare = [input[@"prepare"] boolValue];
        // 正式请求、越界、取消和异常一律清除。只有完整预读批次可以留给同一轮。
        struct Reset {
            Engine *engine;
            bool keep = false;
            ~Reset() { if (!keep) engine->clear(); }
        } reset{this};
        if (prepare && !key) throw 1;
        NSString *mode = input[@"mode"], *system = input[@"system"], *user = input[@"user"];
        for (id value in @[mode ?: NSNull.null, system ?: NSNull.null, user ?: NSNull.null])
            if (![value isKindOfClass:NSString.class] || ![value length]) throw 1;
        if (![mode isEqual:@"chat"] && ![mode isEqual:@"branch"] && ![mode isEqual:@"branches"] &&
            ![mode isEqual:@"practice"] && ![mode isEqual:@"context"] && ![mode isEqual:@"drift"]) throw 1;
        const uint64_t job = [input[@"job"] unsignedLongLongValue];
        const bool first = [input[@"withFirst"] boolValue];
        const bool directions = [mode isEqual:@"branches"] || [input[@"withDirections"] boolValue];
        NSDictionary *review = [input[@"review"] isKindOfClass:NSDictionary.class] ? input[@"review"] : nil;
        // 只有显式 null 才不限。旧请求没有 limit，仍取 4。
        id bound = input[@"limit"];
        const int limit = bound == NSNull.null ? 0 : std::clamp([bound intValue] ?: 4, 1, 8);
        int window = std::clamp([input[@"window"] intValue] ?: maxTokens, 4096, maxTokens);
        int out = [mode isEqual:@"branches"] ? 0 : [mode isEqual:@"chat"] && !directions ? 192 : 112;
        if (first) out += 96;
        if (directions) out += limit ? 160 + 88 * limit : std::min(2048, window / 3);
        if ([mode isEqual:@"context"]) out = 896;
        if ([mode isEqual:@"drift"]) out = 96;
        if ([mode isEqual:@"practice"]) out = 48;
        if (review) out += 896;
        if (cancelled(job)) return @{@"cancelled":@YES};
        Tokens tokens = encode("<|im_start|>system\n", true);
        auto append = [&](const Tokens &v) {tokens.insert(tokens.end(), v.begin(), v.end());};
        append(encode(system.UTF8String, false));
        append(encode("<|im_end|>\n<|im_start|>user\n", true));
        Tokens material = encode(user.UTF8String, false);
        const Tokens end = encode("<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n", true);
        int space = window - (int)tokens.size() - (int)end.size() - out;
        // 交回上层按字段缩短，避免截断结构、选区或控制标记。
        if ((int)material.size() > space) return @{@"error":@"length", @"allowed":@(space), @"actual":@(material.size())};
        append(material);
        if (!prepare) append(end);
        if (cancelled(job)) return @{@"cancelled":@YES};
        if (!reserve((int)tokens.size() + out)) {
            if (window <= 4096) throw 2;
            maxTokens = std::max(4096, window / 2);
            return @{@"error":@"length", @"allowed":@(maxTokens - (window - space)), @"actual":@(material.size())};
        }
        // 必须逐词元完全相符，包括系统指令、历史和 JSON 转义。循环状态不能任意回退。
        if (!prefix.empty() && (![owner isEqual:key] || tokens.size() <= prefix.size() ||
                !std::equal(prefix.begin(), prefix.end(), tokens.begin()))) {
            if (prepare) return @{@"discarded":@YES};
            clear();
        }
        const int reused = (int)prefix.size();
        if (prepare) {
            // 留出未定的分词尾部，不读结束标记。每次只处理一批，方便前台请求插队。
            const int target = std::max(0, (int)tokens.size() - 24) / batchSize * batchSize;
            if (target > reused) {
                if (!decode(tokens.data() + reused, batchSize, reused, false)) throw 2;
                llama_synchronize(ctx);
                if (cancelled(job)) return @{@"cancelled":@YES};
                prefix.insert(prefix.end(), tokens.begin() + reused, tokens.begin() + reused + batchSize);
                owner = key;
            }
            reset.keep = true;
            return @{@"prepared":@(prefix.size()), @"more":@(target > (int)prefix.size()),
                     @"elapsedMs":@(elapsed(start))};
        }
        auto chain = std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)>(
            llama_sampler_chain_init(llama_sampler_chain_default_params()), llama_sampler_free);
        const auto rules = [mode isEqual:@"drift"]
            ? R"gbnf(root ::= "{\"关系\":" ("\"相关\"" | drift ",\"cue\":\"" phrase{1,16} "\"") "}")gbnf" + driftRule(input, true)
            : [mode isEqual:@"context"] ? contextGrammar(input)
            : grammar(mode, first, directions, limit, [input[@"topic"] isEqual:@"name"], review);
        auto constrained = llama_sampler_init_grammar(vocab, rules.c_str(), "root");
        if (!constrained || !chain) throw 2;
        llama_sampler_chain_add(chain.get(), constrained);
        llama_sampler_chain_add(chain.get(), llama_sampler_init_greedy());

        const int length = (int)tokens.size();
        for (int at = reused; at < length; at += batchSize) {
            if (cancelled(job)) return @{@"cancelled":@YES};
            int n = std::min(batchSize, length - at);
            if (!decode(tokens.data() + at, n, at, at + n == length)) throw 2;
        }
        std::string answer;
        size_t emitted = 0;
        const bool streaming = [input[@"stream"] boolValue];
        int count = 0, firstMs = 0;
        for (; count < out; count++) {
            if (cancelled(job)) return @{@"cancelled":@YES};
            llama_token token = choose(chain.get(), constrained);
            if (count == 0) firstMs = elapsed(start);
            if (llama_vocab_is_eog(vocab, token)) break;
            char piece[2048];
            int n = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, false);
            if (n <= 0 || answer.size() + n > (review ? 12288 : 8192)) throw 2;
            answer.append(piece, n);
            // UTF-8 字符可能横跨多个词元。只把已构成完整字符的实际增量交给父进程。
            if (streaming) @autoreleasepool {
                NSString *delta = [[NSString alloc] initWithBytes:answer.data() + emitted
                      length:answer.size() - emitted encoding:NSUTF8StringEncoding];
                if (delta) {
                    send(@{@"delta":delta});
                    emitted = answer.size();
                }
            }
            if (answer.back() == '}') {
                // 单个子问题也以 } 结束，必须等完整对象闭合。
                NSData *data = [NSData dataWithBytes:answer.data() length:answer.size()];
                if ([NSJSONSerialization JSONObjectWithData:data options:0 error:nil]) { count++; break; }
            }
            if (!decode(&token, 1, length + count, true)) throw 2;
        }
        NSString *text = [[NSString alloc] initWithBytes:answer.data() length:answer.size() encoding:NSUTF8StringEncoding];
        if (!text || !text.length) throw 2;
        return @{@"text":text, @"input":@(length), @"output":@(count), @"firstMs":@(firstMs), @"reused":@(reused),
                 @"elapsedMs":@(elapsed(start)), @"allocated":@(llama_n_ctx(ctx)), @"memory":budget::measure(true)};
    }
};
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2 && argc != 4) return 64;
        int fd = atoi(argv[1]);
        struct stat st = {};
        if (fd <= 2 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size > 1500000000 || st.st_size <= 0) return 65;
        FILE *file = fdopen(fd, "rb");
        if (!file) return 65;
        auto start = Clock::now();
        const bool compact = argc == 4 && strcmp(argv[3], "3") == 0;
        budget::start(compact);
        auto quiet = [](enum ggml_log_level, const char *, void *) {};
        ggml_log_set(quiet, nullptr);
        llama_log_set(quiet, nullptr);
        llama_backend_init();
        {
            Engine engine;
            if (compact) engine.maxTokens = 32768;
            if (argc == 4) {
                engine.cancellation = atoi(argv[2]);
                if (engine.cancellation <= 2 || fcntl(engine.cancellation, F_SETFL, O_NONBLOCK) == -1) return 65;
            }
            if (!engine.open(file)) return 76;
            send(@{@"ready":@YES, @"device":@"Metal", @"loadMs":@(elapsed(start)),
                   @"capacity":@(engine.maxTokens), @"cache":@"q8_0", @"sequences":@1, @"readAhead":@YES,
                   @"memory":budget::measure(true)});
            static char line[2 * 1024 * 1024];
            while (fgets(line, sizeof(line), stdin)) @autoreleasepool {
                if (!strchr(line, '\n')) return 66;
                NSData *data = [NSData dataWithBytes:line length:strlen(line)];
                id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                if (![value isKindOfClass:NSDictionary.class]) return 66;
                try { send(engine.run(value)); }
                catch (...) { send(@{@"error":@"inference"}); return 77; }
            }
        }
        llama_backend_free();
    }
    return 0;
}
