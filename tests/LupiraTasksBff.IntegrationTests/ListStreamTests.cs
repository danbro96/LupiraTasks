using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.ServerSentEvents;
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

namespace LupiraTasksBff.IntegrationTests;

public sealed class ListStreamTests(BffTestFactory factory) : IClassFixture<BffTestFactory>
{
    private HttpClient Client() => factory.CreateClient(new WebApplicationFactoryClientOptions
    {
        AllowAutoRedirect = false,
        BaseAddress = new Uri("https://localhost"),
    });

    [Fact]
    public async Task Member_stream_passes_each_frame_through_as_the_upstream_sends_it()
    {
        var client = Client();
        client.DefaultRequestHeaders.Authorization = new("Bearer", BffTestFactory.MintToken());

        await AssertEachFrameArrivesBeforeTheNextIsSentAsync(client, "/api/lists/11111111-1111-1111-1111-111111111111/events");

        Assert.Equal("/lists/11111111-1111-1111-1111-111111111111/events", factory.Upstream.LastStream!.Path);
    }

    [Fact]
    public async Task Guest_stream_reaches_the_shared_list_through_the_cookie_token()
    {
        var client = Client();
        (await client.PostAsync("/auth/guest", JsonContent.Create(new { token = "some-token" }))).EnsureSuccessStatusCode();

        await AssertEachFrameArrivesBeforeTheNextIsSentAsync(client, "/api/share/events");

        var echo = factory.Upstream.LastStream!;
        Assert.Equal("/shared/some-token/events", echo.Path);
        Assert.Empty(echo.Authorization);
    }

    private async Task AssertEachFrameArrivesBeforeTheNextIsSentAsync(HttpClient client, string path)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var req = new HttpRequestMessage(HttpMethod.Get, path);
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));

        using var res = await client.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, timeout.Token);

        res.EnsureSuccessStatusCode();
        Assert.Equal("text/event-stream", res.Content.Headers.ContentType?.MediaType);
        await using var body = await res.Content.ReadAsStreamAsync(timeout.Token);
        await using var frames = SseParser.Create(body).EnumerateAsync(timeout.Token).GetAsyncEnumerator(timeout.Token);

        Assert.True(await frames.MoveNextAsync());
        Assert.Equal("heartbeat", frames.Current.EventType);
        factory.Upstream.SecondFrame.Release();
        Assert.True(await frames.MoveNextAsync());
        Assert.Equal("changed", frames.Current.EventType);
    }
}
