#include <cstdio>
#include <cstdint>
#include <string>
#include <vector>
#include "sherpa-onnx/c-api/c-api.h"

int main(int argc, char **argv) {
  if (argc != 2) return 1;
  const std::string dir(argv[1]);
  auto enc = dir + "/encoder.int8.onnx", dec = dir + "/decoder.int8.onnx";
  auto join = dir + "/joiner.int8.onnx", tokens = dir + "/tokens.txt";
  SherpaOnnxOfflineRecognizerConfig cfg{};
  cfg.model_config.model_type = "nemo_transducer";
  cfg.feat_config.sample_rate = 16000;
  cfg.feat_config.feature_dim = 80;
  cfg.model_config.transducer.encoder = enc.c_str();
  cfg.model_config.transducer.decoder = dec.c_str();
  cfg.model_config.transducer.joiner = join.c_str();
  cfg.model_config.tokens = tokens.c_str();
  cfg.model_config.num_threads = 2;
  cfg.model_config.provider = "cpu";
  cfg.decoding_method = "greedy_search";
  auto engine = SherpaOnnxCreateOfflineRecognizer(&cfg);
  if (!engine) return 2;
  puts("ready");
  fflush(stdout);
  uint32_t count;
  while (fread(&count, sizeof(count), 1, stdin) == 1) {
    if (!count || count > 20 * 16000) return 3;
    std::vector<float> audio(count);
    if (fread(audio.data(), sizeof(float), count, stdin) != count) return 4;
    auto stream = SherpaOnnxCreateOfflineStream(engine);
    if (!stream) return 5;
    SherpaOnnxAcceptWaveformOffline(stream, 16000, audio.data(), count);
    SherpaOnnxDecodeOfflineStream(engine, stream);
    auto result = SherpaOnnxGetOfflineStreamResult(stream);
    if (!result || !result->text) return 6;
    std::string text(result->text);
    SherpaOnnxDestroyOfflineRecognizerResult(result);
    SherpaOnnxDestroyOfflineStream(stream);
    for (auto &ch : text) if (ch == '\r' || ch == '\n') ch = ' ';
    puts(text.c_str());
    fflush(stdout);
  }
  SherpaOnnxDestroyOfflineRecognizer(engine);
}
